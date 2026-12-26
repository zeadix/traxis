"""Read-only camera policy validation, encoder capability probes and sizing."""
from concurrent.futures import ThreadPoolExecutor
import functools
import os
import shutil
import subprocess

CODECS = ("raw", "jpeg", "h264", "hevc")
SOFTWARE = {"jpeg": "mjpeg", "h264": "libx264", "hevc": "libx265"}
OUTPUT_FORMAT = {"jpeg": "mjpeg", "h264": "h264", "hevc": "hevc"}
RANGES = {"width": (0, 16384), "height": (0, 16384), "fps": (0, 240),
          "bitrate": (1, 500_000), "quality": (1, 100), "crf": (0, 51), "gop": (.1, 10)}
HARDWARE = ("nvenc", "nvmpi", "qsv", "vaapi", "v4l2m2m", "videotoolbox", "amf")


def encoder_choices(codec):
    if codec == "jpeg":
        return ["mjpeg"]
    return [codec+"_"+suffix for suffix in HARDWARE] + [SOFTWARE[codec]]


def clean_env():
    return {k: v for k, v in os.environ.items() if k not in ("TRAXIS_AGENT_TOKEN", "TRAXIS_READ_TOKEN")}


def geometry(image, policy):
    w, h = image["width"], image["height"]
    scale = min(1, (policy.get("width") or w)/w, (policy.get("height") or h)/h)
    # 4:2:0 requires even dimensions. Never upscale.
    width = int(w*scale)//2*2
    height = int(h*scale)//2*2
    if width < 2 or height < 2:
        raise ValueError("recording resolution too small")
    return width, height


def codec_args(policy, fps, width, height):
    codec = policy["codec"]
    encoder = policy["encoder"]
    filters = ["scale=%d:%d:flags=bilinear" % (width, height)]
    args = ["-c:v", encoder, "-threads:v", "1" if codec == 'jpeg' else '2']
    if codec == "jpeg":
        q = round(2 + (100-policy.get("quality", 85))*29/99)
        args += ["-q:v", str(q), "-pix_fmt", "yuvj420p"]
    else:
        key = max(1, round(fps*policy.get("gop", 1)))
        args += ["-g", str(key), "-bf", "0"]
        if encoder.endswith("_vaapi"):
            filters += ["format=nv12", "hwupload"]
        elif encoder.endswith("_qsv"):
            filters.append("format=nv12")
        else:
            args += ["-pix_fmt", "yuv420p"]
        if encoder.endswith("_nvenc"):
            args += ["-tune", "ull", "-delay", "0", "-zerolatency", "1", "-rc-lookahead", "0", "-forced-idr", "1"]
        elif encoder.endswith(("_qsv", "_vaapi")):
            args += ["-async_depth", "1"]
        elif encoder.endswith("_videotoolbox"):
            args += ["-realtime", "1"]
        elif encoder.endswith("_amf"):
            args += ["-usage", "ultralowlatency"]
        if encoder in ("libx264", "libx265"):
            args += ["-preset", "veryfast", "-tune", "zerolatency"]
            if codec == "h264":
                args += ["-x264-params", "repeat-headers=1:aud=1:scenecut=0"]
            else:
                args += ["-x265-params", "pools=none:frame-threads=1:log-level=error:repeat-headers=1:aud=1:open-gop=0:scenecut=0"]
        if "crf" in policy:
            args += ["-crf", str(policy["crf"])]
        else:
            rate = str(policy.get("bitrate", 4000)) + "k"
            args += ["-b:v", rate, "-maxrate", rate, "-bufsize", rate]
    return ["-vf", ",".join(filters)] + args + ["-f", OUTPUT_FORMAT[codec], "pipe:1"]


def command(encoder):
    args = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-filter_threads", "1"]
    if encoder.endswith("_vaapi"):
        args += ["-vaapi_device", "/dev/dri/renderD128"]
    return args


def _probe(pair):
    # Probe the exact low-delay packet workflow, not just ffmpeg -encoders.
    # Some machines expose NVENC/VAAPI without a usable driver or device.
    from camera_input import Frame
    from camera_stream import Encoder
    codec, name = pair
    frame = Frame(256,144,"rgb8",256*3,memoryview(bytes(256*144*3)),b"",0)
    encoder = None
    try:
        encoder = Encoder(dict(encoder=name,codec=codec,gop=.2),frame,10)
        for i in range(3):
            payload, key = encoder.packet(frame, timeout=1)
            if codec == "jpeg":
                if not payload.startswith(b"\xff\xd8"):
                    return None
            elif i != 1:
                # Both GOPs need self-contained parameter sets for random seeks.
                nals = [n for n in payload.split(b"\0\0\x01")[1:] if n]
                types = {n[0] & 31 if codec=="h264" else n[0] >> 1 & 63 for n in nals}
                required = {5,7,8} if codec == "h264" else {32,33,34}
                if not key or not required <= types or (codec=="hevc" and not types & {19,20,21}):
                    return None
        return name
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError):
        return None
    finally:
        if encoder:
            if encoder.proc.poll() is None:
                encoder.proc.kill()
            try:
                encoder.close()
            except (OSError, RuntimeError):
                pass


@functools.lru_cache(maxsize=1)
def probe_encoders():
    if not shutil.which("ffmpeg"):
        return ()
    try:
        text = subprocess.check_output(["ffmpeg", "-hide_banner", "-encoders"], timeout=4,
                                       env=clean_env(), stderr=subprocess.DEVNULL).decode(errors="replace")
    except (OSError, subprocess.SubprocessError):
        return ()
    installed = {row.split()[1] for row in text.splitlines() if row.strip().startswith("V") and len(row.split()) >= 2}
    pairs = [(c,n) for c in SOFTWARE for n in encoder_choices(c) if n in installed]
    with ThreadPoolExecutor(max_workers=3, thread_name_prefix="probe") as pool:
        return tuple(n for n in pool.map(_probe,pairs) if n)


def validate(cameras, selected, topics, encoders):
    if not isinstance(cameras, dict) or len(cameras) > 64:
        raise ValueError("expected at most 64 camera policies by topic")
    policies = {}
    for name, requested in cameras.items():
        if not isinstance(name, str) or name not in topics or (selected and name not in selected):
            raise ValueError("camera topic unavailable or unselected: " + str(name))
        if not isinstance(requested, dict) or set(requested)-set(RANGES)-{"codec", "encoder", "keepOriginal"}:
            raise ValueError("unknown camera options")
        codec = requested.get("codec")
        if codec not in CODECS:
            raise ValueError("invalid camera codec")
        if type(requested.get("keepOriginal", False)) is not bool:
            raise ValueError("keepOriginal must be boolean")
        for field, (low, high) in RANGES.items():
            if field in requested:
                n = requested[field]
                if ((type(n) is not int and not (field in ("gop","fps") and type(n) is float))
                        or not low <= n <= high):
                    raise ValueError("invalid camera " + field)
        if 0 < requested.get("fps", 0) < .1:
            raise ValueError("camera fps must be zero or at least 0.1")
        if codec == "raw":
            if any(requested.get(k) for k in ("width", "height", "fps")):
                raise ValueError("raw mode preserves resolution and frame rate")
            continue
        if not topics[name].get("image", {}).get("transcodable"):
            raise ValueError("unsupported or protected image topic: " + name)
        image = topics[name]["image"]
        geometry(image, requested)
        if image["format"] == "jpeg":
            try:
                from PIL import Image
            except ImportError as exc:
                raise ValueError("JPEG source conversion requires Pillow") from exc
        output = name + ("/traxis" if requested.get("keepOriginal") else "")
        if output + "/traxis_camera_info" in topics:
            raise ValueError("derived calibration topic already exists: "+output+"/traxis_camera_info")
        if requested.get("keepOriginal") and name+"/traxis" in topics:
            raise ValueError("derived camera topic already exists: "+name+"/traxis")
        if "crf" in requested and "bitrate" in requested:
            raise ValueError("choose bitrate or CRF")
        if codec == "jpeg" and ("crf" in requested or "bitrate" in requested):
            raise ValueError("JPEG uses quality instead of CRF/bitrate")
        choices = [e for e in encoder_choices(codec) if e in encoders and
                   ("crf" not in requested or e == SOFTWARE[codec])]
        encoder = requested.get("encoder", "auto")
        if encoder == "auto" and choices:
            encoder = choices[0]
        if encoder not in choices:
            raise ValueError("encoder unavailable for " + codec + " on " + name)
        policies[name] = dict(requested, encoder=encoder)
    return policies


def estimate(policies, selected, topics, space):
    cameras = {}
    total = 0
    known = False
    unknown = False
    for topic, info in topics.items():
        if selected and topic not in selected:
            continue
        if topic not in policies:
            total += info["rate"]
            known |= info["rate"] > 0
            unknown |= bool(info.get("image")) and not info["rate"]
            continue
        p = policies[topic]
        w, h = geometry(info["image"], p)
        limit = p.get("fps") or None
        source = info["hz"] or None
        fps = min(source, limit) if source and limit else (source or limit)
        rate = None
        if p["codec"] != "jpeg" and "crf" not in p:
            rate = p.get("bitrate", 4000)*125
            known = True
            total += rate
        else:
            unknown = True  # JPEG/CRF require measured samples
        if p.get("keepOriginal"):
            # A newly discovered or stale input has no measured rate yet.
            # Counting only the encoded stream can understate storage by orders
            # of magnitude when full-resolution originals are retained.
            unknown |= not info["rate"]
            total += info["rate"]
        cameras[topic] = dict(codec=p["codec"], encoder=p["encoder"], width=w, height=h, fps=fps, rate=rate)
    return dict(cameras=cameras, rate=total if known and not unknown else None,
                remainingSeconds=space//total if total and not unknown else None)
