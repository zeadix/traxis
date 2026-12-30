# xvdata export-mcap

Export an XVP package, a time window or selected topics to standard MCAP. By default, the export retains the message bytes and schemas. With a field redaction policy, the export keeps only the specified topics and fields. Video and image tracks are excluded.

```sh
xvdata export-mcap <pkg-dir|pkg.xvp> -o <out.mcap>
```

## Options

| Option | Description |
| --- | --- |
| ` --t0 &lt;NS&gt;` | Start of the time window (nanosecond timestamp; default: the start of the package) |
| ` --t1 &lt;NS&gt;` | End of the time window (default: the end of the package) |
| ` --topics &lt;a,b,c&gt;` | Topic list (comma separated; default = all non-video channels) |
| `--strip-metadata` | Omit source channel metadata, auxiliary metadata and attachments. Keep topic names, schemas and message contents. |
| ` --redact-json &lt;policy.json&gt;` | A JSON object mapping topic names to lists of allowed JSON Pointer paths. Use * for all elements of an array. Removes schemas, source metadata and attachments, requires a new output path and cannot be combined with --topics. |
| ` --redact-fields &lt;policy.json&gt;` | Apply the same JSON Pointer allowlist to JSON, ROS1 .msg, plain CDR1/CDR2 with ROS2 .msg, CDR1/CDR2 with ROS2 IDL (including PL_CDR and PL_CDR2), and Protobuf with a FileDescriptorSet. Write selected channels as schema-less JSON and omit source metadata and attachments. Each binary message and schema is capped at 4 MiB. Requires a new output path and cannot be combined with --redact-json or --topics. |
| `-o,  --output &lt;out.mcap&gt;` | Output file (required) |
