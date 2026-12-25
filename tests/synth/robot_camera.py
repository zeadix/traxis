"""Deterministic pinhole sensors for the generated ROS robot recordings.

Ray cast against oriented bounding boxes of the robot visuals and set. The
depth channel uses the same nearest surface as the RGB image. No image files
are read, and no GPU or window server is needed.
"""
from functools import cache
from io import BytesIO

import numpy as np
from PIL import Image

from gen_drive import T, header

W, H = 320, 180


def camera_info(link, lens, t):
    f = lens*H
    k = np.array([f, 0, W/2, 0, f, H/2, 0, 0, 1])
    p = np.array([f, 0, W/2, 0, 0, f, H/2, 0, 0, 0, 1, 0])
    roi = T["sensor_msgs/msg/RegionOfInterest"](0, 0, 0, 0, False)
    return T["sensor_msgs/msg/CameraInfo"](header(link, t), H, W, "plumb_bob", np.zeros(5), k,
                                           np.eye(3).ravel(), p, 0, 0, roi)


@cache
def rays(lens):
    x, y = np.meshgrid((np.arange(W)+.5-W/2)/(lens*H), (np.arange(H)+.5-H/2)/(lens*H))
    return np.stack([x, y, np.ones_like(x)], axis=2).astype(np.float32)


def camera_image(boxes, camera, lens):
    rotation = camera.matrix()
    dirs = rays(lens) @ rotation.T.astype(np.float32)
    origin = np.array(camera.point)
    dz = dirs[..., 2]
    depth = np.full((H, W), 24., np.float32)
    ground_z = -.06 if any(point.point[2] < 0 for point, _, _ in boxes) else 0.
    np.divide(ground_z-origin[2], dz, out=depth, where=dz < -.001)
    depth = np.minimum(depth, 24)
    x, y = (origin[:2]+dirs[..., :2]*depth[..., None]).transpose(2, 0, 1)
    pixels = np.empty((H, W, 3), np.uint8)
    pixels[:] = (137, 156, 175)
    pixels[(x % .5 < .012) | (y % .5 < .012)] = (106, 125, 148)
    pixels[depth >= 24] = (212, 230, 242)

    for frame, size, color in boxes:
        # Bound the projected surface by its enclosing sphere to avoid
        # intersecting the entire image plane with every tiny component.
        pos = np.asarray(frame.point)
        cx, cy, cz = (pos-origin) @ rotation
        radius = np.linalg.norm(size)/2
        if cz + radius <= .005:
            continue
        a, b, c, d = 0, W, 0, H
        if cz > radius:
            f = lens*H/cz
            k = radius*f/(cz-radius)
            dx, dy = k*(cz+abs(cx))+2, k*(cz+abs(cy))+2
            a, b = max(0, int(W/2+f*cx-dx)), min(W, int(W/2+f*cx+dx))
            c, d = max(0, int(H/2+f*cy-dy)), min(H, int(H/2+f*cy+dy))
            if a >= b or c >= d:
                continue
        region = np.s_[c:d, a:b]
        axes = frame.matrix()
        center = ((pos-origin) @ axes).astype(np.float32)
        extents = np.asarray(size, np.float32)/2
        ray = dirs[region] @ axes.astype(np.float32)
        ray[abs(ray) < 1e-8] = 1e-8
        lower, upper = (center-extents)/ray, (center+extents)/ray
        distance = np.minimum(lower, upper)
        near = distance.max(axis=2)
        hit = (near >= .005) & (near < depth[region]) & (near <= np.maximum(lower, upper).min(axis=2))
        if not hit.any():
            continue
        depth[region][hit] = near[hit]
        side = distance[hit].argmax(axis=1)
        sign = -np.sign(ray[hit][np.arange(len(side)), side])
        normal = axes.T[side]*sign[:, None]
        shade = .69 + .31*np.maximum(0, normal @ [.28, -.34, .89])
        rgb = np.array(list(bytes.fromhex(color)))
        pixels[region][hit] = shade[:, None]*rgb
    png = BytesIO()
    Image.fromarray(pixels).save(png, format="PNG")
    return png.getvalue(), np.rint(depth*1000).astype("<u2")
