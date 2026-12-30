"""S3-compatible private recording objects accessed through the AWS SDK."""
import json
import re
from urllib.parse import urlsplit


class ObjectChanged(OSError):
    """Storage metadata disagrees with the recorded object description."""


class S3Objects:
    def __init__(self, client, bucket, prefix, transfer_config=None, sdk_errors=(OSError,)):
        self.client = client
        self.bucket = bucket
        self.prefix = prefix.strip("/")
        self.transfer_config = transfer_config
        self.sdk_errors = sdk_errors
        self.identity = json.dumps([client.meta.endpoint_url.rstrip("/"), bucket, self.prefix])

    @classmethod
    def connect(cls, bucket, prefix, endpoint, region):
        if endpoint:
            url = urlsplit(endpoint)
            if (url.scheme != "https" and
                    not (url.scheme == "http" and url.hostname in {"localhost", "127.0.0.1", "::1"})):
                raise ValueError("The S3 endpoint must use HTTPS or loopback HTTP")
            if not url.hostname or url.username or url.password or url.query or url.fragment:
                raise ValueError("Invalid S3 endpoint")
        if not re.fullmatch(r"[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]", bucket):
            raise ValueError("Invalid S3 bucket name")
        parts = prefix.strip("/").split("/")
        if any(not re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", part) or part in {".", ".."} for part in parts):
            raise ValueError("Use a dedicated S3 prefix with letters, digits, dots, hyphens or underscores")
        if len(prefix) > 512:
            raise ValueError("S3 prefix is too long")

        try:
            import boto3
            from boto3.exceptions import Boto3Error
            from boto3.s3.transfer import TransferConfig
            from botocore.config import Config
            from botocore.exceptions import BotoCoreError, ClientError
        except ImportError as error:
            raise ValueError("S3 storage requires boto3 1.36 or newer") from error
        errors = (Boto3Error, BotoCoreError, ClientError, OSError)
        try:
            client = boto3.client(
                "s3", endpoint_url=endpoint, region_name=region,
                config=Config(
                    connect_timeout=5, read_timeout=30, max_pool_connections=16,
                    retries={"mode": "standard", "total_max_attempts": 3},
                    ignore_configured_endpoint_urls=True,
                    request_checksum_calculation="when_required",
                    response_checksum_validation="when_required",
                    s3={"addressing_style": "path"} if endpoint else None,
                ),
            )
            transfer = TransferConfig(max_concurrency=2, multipart_chunksize=16 * 1024**2,
                                      preferred_transfer_client="classic")
        except errors + (TypeError,) as error:
            raise ValueError("Could not initialize the S3 client. Check credentials and boto3 version.") from error
        return cls(client, bucket, prefix, transfer, errors)

    def key(self, ident):
        return f"{self.prefix}/{ident}"

    def _request(self, method, ident, **values):
        try:
            return method(Bucket=self.bucket, Key=self.key(ident), **values)
        except self.sdk_errors as error:
            response = getattr(error, "response", None) or {}
            status = response.get("ResponseMetadata", {}).get("HTTPStatusCode")
            code = response.get("Error", {}).get("Code")
            if code == "NoSuchKey" or (status == 404 and code != "NoSuchBucket"):
                raise FileNotFoundError("Recording is missing from object storage") from error
            raise OSError("Object storage request failed") from error

    def put(self, file, ident, digest):
        self._request(self.client.upload_file, ident, Filename=str(file), Config=self.transfer_config,
                      ExtraArgs={
                          "Metadata": {"traxis-sha256": digest},
                          "ContentType": "application/octet-stream",
                          "CacheControl": "private, no-store",
                      })

    def delete(self, ident):
        try:
            self._request(self.client.delete_object, ident)
        except FileNotFoundError:
            pass

    def _validate(self, values, size, digest):
        # S3 multipart ETags are opaque. The browser gets the immutable SHA-256
        # recorded during upload, and ranged responses must carry its metadata.
        if values.get("ContentLength") != size or values.get("Metadata", {}).get("traxis-sha256") != digest:
            raise ObjectChanged("S3 object does not match the local recording index")

    def head(self, ident, size, digest):
        self._validate(self._request(self.client.head_object, ident), size, digest)

    def get(self, ident, size, digest, interval):
        if interval is None:
            values = self._request(self.client.get_object, ident)
            length, span, status = size, None, 200
        else:
            start, end = interval
            values = self._request(self.client.get_object, ident, Range=f"bytes={start}-{end}")
            length, span, status = end - start + 1, f"bytes {start}-{end}/{size}", 206
        body = values["Body"]
        try:
            self._validate(values, length, digest)
            if (values.get("ContentRange") != span or
                    values.get("ResponseMetadata", {}).get("HTTPStatusCode") != status):
                raise ObjectChanged("Unexpected S3 range response")
        except ObjectChanged:
            body.close()
            raise
        return body
