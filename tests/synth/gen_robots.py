#!/usr/bin/env python3
"""Generate four 16 s synthetic XVP packages using xvdata convert and validate.

    cargo build --release -p xv-cli
    python3 tests/synth/gen_robots.py /tmp/new-samples

Requires Python 3.10+, numpy, rosbags, mcap and Pillow. The output root can
exist but the selected sample directories must be new. Use --only for one
sample. All poses use metres, radians and ROS (x, y, z, w) quaternions.
No real recordings, downloaded assets or system clocks are used.
"""
import argparse
from dataclasses import dataclass
from math import acos, atan2, cos, hypot, pi, sin, tau
from pathlib import Path
import shutil
import subprocess
import tempfile
import xml.etree.ElementTree as ET

import numpy as np
from mcap.writer import CompressionType, Writer

from gen_drive import T, TS, header, js, ns, pose, stamp
from robot_camera import camera_image, camera_info

SECONDS = 16
RATE = 20
SAMPLES = ("amr", "arm", "grasp", "humanoid")
ZERO = (0., 0., 0.)
X, Y, Z = (1., 0., 0.), (0., 1., 0.), (0., 0., 1.)
DARK, STEEL, WHITE, TEAL, ORANGE = "213752", "65819a", "d7ebf4", "17bdaf", "fc812e"
BASE, MAP = "base_link", "map"


def xyz(p):
    return dict(zip("xyz", p))


def text(p):
    return " ".join(f"{x:.12g}" for x in p)


def rgba(color):
    return dict(zip("rgba", [v / 255 for v in bytes.fromhex(color)] + [1.]))


def product(q, p):
    x, y, z, w = q
    i, j, k, a = p
    return (w*i + x*a + y*k - z*j, w*j + y*a + z*i - x*k,
            w*k + z*a + x*j - y*i, w*a - x*i - y*j - z*k)


def rotation(axis, angle):
    return (*[v*sin(angle/2) for v in axis], cos(angle/2))


def quaternion(rpy):
    r, p, y = rpy
    return product(rotation(Z, y), product(rotation(Y, p), rotation(X, r)))


@dataclass
class Frame:
    point: tuple = ZERO
    q: tuple = (0., 0., 0., 1.)

    def matrix(self):
        x, y, z, w = self.q
        return np.array([[1-2*(y*y+z*z), 2*(x*y-z*w), 2*(x*z+y*w)],
                         [2*(x*y+z*w), 1-2*(x*x+z*z), 2*(y*z-x*w)],
                         [2*(x*z-y*w), 2*(x*w+y*z), 1-2*(x*x+y*y)]])

    def compose(self, other):
        return Frame(tuple(self.point + self.matrix() @ other.point), product(self.q, other.q))

    def pose(self):
        return T["geometry_msgs/msg/Pose"](T["geometry_msgs/msg/Point"](*self.point),
                                           T["geometry_msgs/msg/Quaternion"](*self.q))

    def tf(self, t, parent, child):
        transform = T["geometry_msgs/msg/Transform"](T["geometry_msgs/msg/Vector3"](*self.point),
                                                     T["geometry_msgs/msg/Quaternion"](*self.q))
        return T["geometry_msgs/msg/TransformStamped"](header(parent, t), child, transform)


@dataclass
class Joint:
    name: str
    parent: str
    child: str
    origin: Frame
    kind: str
    axis: tuple
    mimic: str

    def local(self, angles):
        if self.kind == "fixed":
            return self.origin
        value = angles[self.mimic or self.name]
        if self.kind == "prismatic":
            return self.origin.compose(Frame(tuple(a*value for a in self.axis)))
        return self.origin.compose(Frame(ZERO, rotation(self.axis, value)))


class Model:
    """Use one kinematic tree for URDF, TF, pose telemetry and sensor geometry."""

    def __init__(self, name):
        self.name = name
        self.xml = ET.Element("robot", name="xv_" + name)
        self.links = {BASE: ET.SubElement(self.xml, "link", name=BASE)}
        self.joints = []
        self.visuals = []
        self.cameras = {}

    def link(self, child, parent, origin, name=None, axis=Z, kind="revolute",
             limits=(-pi, pi), rpy=ZERO, mimic=""):
        if name is None:
            kind, name = "fixed", "mount_" + child
        self.links[child] = ET.SubElement(self.xml, "link", name=child)
        joint = ET.SubElement(self.xml, "joint", name=name, type=kind)
        ET.SubElement(joint, "parent", link=parent)
        ET.SubElement(joint, "child", link=child)
        ET.SubElement(joint, "origin", xyz=text(origin), rpy=text(rpy))
        if kind != "fixed":
            ET.SubElement(joint, "axis", xyz=text(axis))
            if kind != "continuous":
                ET.SubElement(joint, "limit", lower=str(limits[0]), upper=str(limits[1]),
                              velocity="4", effort="80")
            if mimic:
                ET.SubElement(joint, "mimic", joint=mimic, multiplier="1", offset="0")
        self.joints.append(Joint(name, parent, child, Frame(origin, quaternion(rpy)), kind, axis, mimic))

    def add(self, link, pos, size, color, rpy=ZERO):
        visual = ET.SubElement(self.links[link], "visual")
        ET.SubElement(visual, "origin", xyz=text(pos), rpy=text(rpy))
        material = ET.SubElement(visual, "material", name="paint_" + color)
        ET.SubElement(material, "color", rgba=text(rgba(color).values()))
        geom = ET.SubElement(visual, "geometry")
        if isinstance(size, (float, int)):
            ET.SubElement(geom, "sphere", radius=str(size))
            bounds = (2*size,) * 3
        elif len(size) == 2:
            ET.SubElement(geom, "cylinder", radius=str(size[0]), length=str(size[1]))
            bounds = (2*size[0], 2*size[0], size[1])
        else:
            ET.SubElement(geom, "box", size=text(size))
            bounds = size
        self.visuals.append((link, Frame(pos, quaternion(rpy)), bounds, color))

    def camera(self, name, parent, position, rpy, lens):
        frame = name + "_optical"
        self.link(frame, parent, position, rpy=rpy)
        self.cameras[name] = (frame, lens)

    def frames(self, root, joints):
        result = {BASE: root, MAP: Frame()}
        for joint in self.joints:
            result[joint.child] = result[joint.parent].compose(joint.local(joints))
        return result

    def transforms(self, root, t, joints, static):
        transforms = [j.local(joints).tf(t, j.parent, j.child) for j in self.joints if (j.kind == "fixed") == static]
        if static == (self.name != "amr"):
            transforms.insert(0, root.tf(t, MAP, BASE))
        return T["tf2_msgs/msg/TFMessage"](transforms)

    def urdf(self):
        ET.indent(self.xml)
        return ET.tostring(self.xml, encoding="unicode") + "\n"


def arm_model(with_cameras):
    m = Model("grasp" if with_cameras else "arm")
    m.add(BASE, (0, 0, .025), (.135, .05), DARK)
    m.add(BASE, (0, 0, .06), (.11, .035), STEEL)
    m.link("turret", BASE, (0, 0, .08), "shoulder_pan", Z)
    m.add("turret", (0, 0, .115), (.093, .23), WHITE)
    m.add("turret", (0, 0, .025), (.095, .022), TEAL)
    m.link("upper_arm", "turret", (0, 0, .22), "shoulder_lift", Y, limits=(-2.4, 1.3))
    m.link("forearm", "upper_arm", (.36, 0, 0), "elbow", Y, limits=(-2.6, 2.6))
    m.link("wrist_pitch", "forearm", (.31, 0, 0), "wrist_pitch_joint", Y)
    for link, length, radius in [("upper_arm", .36, .083), ("forearm", .31, .071), ("wrist_pitch", .10, .055)]:
        m.add(link, ZERO, (radius, .145), DARK, (pi/2, 0, 0))
        for sign in [-1, 1]:
            m.add(link, (0, sign*.076, 0), (radius*.75, .013), TEAL, (pi/2, 0, 0))
        m.add(link, (length/2, 0, 0), (length, .104, 1.45*radius), WHITE)
        m.add(link, (length/2, 0, .72*radius), (.52*length, .063, .005), STEEL)
    m.link("wrist_roll", "wrist_pitch", (.1, 0, 0), "wrist_roll_joint", X)
    m.add("wrist_roll", (0, 0, -.025), (.055, .085), STEEL)
    m.link("gripper_base", "wrist_roll", (0, 0, -.067), "wrist_yaw_joint", Z)
    m.add("gripper_base", (0, 0, -.012), (.105, .155, .034), DARK)
    m.add("gripper_base", (.052, 0, -.012), (.006, .105, .016), TEAL)
    m.link("tool0", "gripper_base", (0, 0, -.103))
    for sign, side in [(-1, "right"), (1, "left")]:
        link = side + "_finger"
        m.link(link, "gripper_base", (0, sign*.007, -.027), link + "_joint", (0, sign, 0),
               kind="prismatic", limits=(.005, .065), mimic="right_finger_joint" if sign > 0 else "")
        m.add(link, (0, 0, -.049), (.043, .014, .098), STEEL)
        m.add(link, (0, 0, -.077), (.044, .015, .033), ORANGE)
    if with_cameras:
        m.camera("top", BASE, (.78, 0, 1.34), (pi, .37, -0.02), 1.18)
        m.camera("wrist", "gripper_base", (.11, 0, .015), (pi, .75, 0), 1.04)
    return m


# Both transfer cycles reverse through the same waypoints. Linear distances
# are eased between keyframes before solving the shoulder/elbow triangle.
STEPS = [(0., .32, .128, "approach"), (1.6, .050, .128, "close"),
         (2.2, .050, .064, "lift"), (3.4, .31, .064, "transfer"),
         (4.8, .31, .064, "lower"), (6., .050, .064, "release"),
         (6.6, .050, .128, "retreat"), (8., .32, .128, "finish")]


def ease(x):
    u = min(1., max(0., x))
    return u*u*(3-2*u)


def grasp(t):
    cycle = 1 if t >= 8 else 0
    s = t-8*cycle
    i = next((i for i in range(1, len(STEPS)) if STEPS[i][0] >= s), len(STEPS)-1)
    a, z0, w0, stage = STEPS[i-1]
    b, z1, w1, _ = STEPS[i]
    u = ease((s-a)/(b-a))
    z, width = z0 + (z1-z0)*u, w0 + (w1-w0)*u
    v = ease((s-3.4)/1.4)
    y = .31*(2*v-1)*(1-2*cycle)
    contact = 2.2 <= s <= 6
    return (.46, y, z), width, contact, stage


def arm_angles(t):
    (x, y, z), width, _contact, _stage = grasp(t)
    yaw = atan2(y, x)
    r, h = hypot(x, y)-.1, z+.17-.30
    elbow = acos((r*r+h*h-.36**2-.31**2)/(2*.36*.31))
    shoulder = atan2(-h, r) - atan2(.31*sin(elbow), .36+.31*cos(elbow))
    # A slight wrist scan above the workpiece, level throughout contact.
    roll = .22*sin(t*pi/4)*ease((width-.064)/.064)*ease((z-.05)/.25)
    return dict(shoulder_pan=yaw, shoulder_lift=shoulder, elbow=elbow,
                wrist_pitch_joint=-elbow-shoulder, wrist_roll_joint=roll,
                wrist_yaw_joint=-yaw, right_finger_joint=width/2)


def workcell(t):
    (x, y, z), _width, contact, _stage = grasp(t)
    return [
        ((.27, 0, -.026), (.99, 1.02, .052), DARK),
        ((.27, 0, -.007), (.98, 1.01, .012), STEEL),
        ((.46, -.31, .009), (.226, .212, .018), TEAL),
        ((.46, .31, .009), (.226, .212, .018), WHITE),
        ((x, y, z if contact else .050), (.064, .064, .064), ORANGE),
        ((.28, -.49, .003), (.95, .012, .006), ORANGE),
        ((.28, .49, .003), (.95, .012, .006), ORANGE),
    ]


def humanoid_model():
    m = Model("humanoid")
    m.add(BASE, (0, 0, .82), (.21, .285, .14), DARK)
    m.link("torso", BASE, (0, 0, .86), "waist_yaw", Z, limits=(-.8, .8))
    m.add("torso", (0, 0, .18), (.19, .24, .3), STEEL)
    m.add("torso", (0, 0, .35), (.24, .38, .24), WHITE)
    m.add("torso", (.123, 0, .36), (.008, .19, .045), TEAL)
    m.link("head", "torso", (0, 0, .56), "neck_yaw", Z, limits=(-1.2, 1.2))
    m.add("head", ZERO, (.19, .235, .19), WHITE)
    m.add("head", (.085, 0, .015), (.047, .22, .097), DARK)
    m.add("head", (.112, 0, .016), (.01, .156, .015), TEAL)
    m.camera("head", "head", (.12, 0, .02), (-pi/2-.54, 0, -pi/2), 1.2)
    for side, s in [("left_", 1), ("right_", -1)]:
        m.link(side + "upper_arm", "torso", (0, s*.24, .39), side + "shoulder_pitch", Y)
        m.add(side+"upper_arm", ZERO, .081, TEAL)
        m.add(side+"upper_arm", (0, 0, -.14), (.063, .27), WHITE)
        m.link(side+"forearm", side+"upper_arm", (0, 0, -.28), side+"elbow", Y)
        m.add(side+"forearm", ZERO, .067, DARK)
        m.add(side+"forearm", (0, 0, -.127), (.055, .255), WHITE)
        m.link(side+"tool0", side+"forearm", (0, 0, -.29), side+"wrist", X)
        m.add(side+"tool0", ZERO, (.104, .082, .114), DARK)
        m.add(side+"tool0", (0, 0, -.056), (.09, .075, .019), ORANGE)
        m.link(side+"leg", BASE, (0, s*.102, .78), side+"hip", Y)
        m.add(side+"leg", (0, 0, -.17), (.075, .34), WHITE)
        m.link(side+"shin", side+"leg", (0, 0, -.34), side+"knee", Y)
        m.add(side+"shin", ZERO, .079, DARK)
        m.add(side+"shin", (0, 0, -.17), (.064, .34), STEEL)
        m.link(side+"foot", side+"shin", (0, 0, -.34), side+"ankle", Y)
        m.add(side+"foot", (.04, 0, -.05), (.25, .146, .10), DARK)
        m.add(side+"foot", (.04, 0, -.085), (.256, .15, .022), TEAL)
    return m


def humanoid_angles(t):
    w = pi*t
    joints = {"waist_yaw": .23*sin(w/2), "neck_yaw": .29*sin(w/4+.2)}
    for side, s in [("left_", 1), ("right_", -1)]:
        lift = max(0., s*sin(w))**2
        joints[side+"shoulder_pitch"] = -.43 + .53*s*sin(w)
        joints[side+"elbow"] = -.86 + .36*s*cos(w*.5)
        joints[side+"wrist"] = .4*s*cos(w)
        joints[side+"hip"] = -.62*lift
        joints[side+"knee"] = 1.08*lift
        joints[side+"ankle"] = -.46*lift
    return joints


def studio():
    items = [((0, 0, -.017), (1.35, 1.18, .034), STEEL)]
    for i in range(5):
        items.append(((1.3, .66*(i-2), .23+.07*i), (.36, .36, .46+.14*i), [TEAL, WHITE, ORANGE, WHITE, TEAL][i]))
    return items


def amr_model():
    m = Model("amr")
    m.add(BASE, (0, 0, .18), (.80, .536, .19), DARK)
    m.add(BASE, (0, 0, .31), (.68, .516, .124), WHITE)
    m.add(BASE, (.34, 0, .31), (.024, .423, .054), TEAL)
    m.link("laser", BASE, (0, 0, .48))
    m.add("laser", (0, 0, -.044), (.093, .135), STEEL)
    m.add("laser", ZERO, (.095, .04), ORANGE)
    for side, s in [("left", 1), ("right", -1)]:
        wheel = side + "_wheel"
        m.link(wheel, BASE, (0, .29*s, .148), wheel+"_joint", Y, kind="continuous")
        m.add(wheel, ZERO, (.148, .081), DARK, (pi/2, 0, 0))
        m.add(wheel, (0, .04*s, 0), (.099, .018), WHITE, (pi/2, 0, 0))
        m.add(wheel, (0, .05*s, 0), (.13, .01, .026), TEAL)
    m.camera("front", BASE, (.412, 0, .31), (-pi/2-.1, 0, -pi/2), 1.28)
    return m


def course(t):
    theta = tau*t/SECONDS + .13*sin(tau*2*t/SECONDS)
    yaw = theta+pi/2
    speed = tau/SECONDS*(1+.26*cos(tau*2*t/SECONDS))
    return Frame((2.3*cos(theta), 2.3*sin(theta), 0), rotation(Z, yaw)), theta, speed


def wheel_angles(t):
    _, theta, _ = course(t)
    return dict(left_wheel_joint=(2.3-.29)*theta/.148, right_wheel_joint=(2.3+.29)*theta/.148)


def warehouse():
    boxes = []
    for s in [-1, 1]:
        boxes.extend([
            ((s*3.9, 0, .63), (.14, 7.94, 1.26), WHITE),
            ((0, s*3.9, .63), (7.94, .14, 1.26), STEEL),
            ((s*3.37, s*2.25, .53), (.71, 1.51, 1.06), TEAL),
            ((s*2.25, -s*3.37, .45), (1.42, .83, .90), ORANGE),
            ((s*1.38, s*2.97, .52), (.72, .72, 1.04), DARK),
        ])
    for x in [-.57, .57]:
        for y in [-.57, .57]:
            boxes.append(((x, y, .57), (.98, .98, 1.14), TEAL if x == y else ORANGE))
    return boxes


def grid(t, boxes, inflate=False):
    size, res = 84, .1
    indices = (np.arange(size) + .5 - size/2) * res
    x, y = np.meshgrid(indices, indices)
    cost = np.zeros_like(x)
    for (cx, cy, _), (w, h, _), _ in boxes:
        d = np.hypot(np.maximum(0, abs(x-cx)-w/2), np.maximum(0, abs(y-cy)-h/2))
        cost = np.maximum(cost, np.clip(100 - d*152, 0, 100) if inflate else (d == 0)*100)
    origin = Frame((-size*res/2, -size*res/2, 0))
    info = T["nav_msgs/msg/MapMetaData"](header(MAP, 0).stamp, res, size, size, origin.pose())
    return T["nav_msgs/msg/OccupancyGrid"](header(MAP, t), info, cost.astype(np.int8).ravel())


def laser(t, boxes):
    root, theta, _ = course(t)
    count = 360
    step = tau/count
    a = theta + pi/2 - pi + step*np.arange(count)
    directions = np.array([np.cos(a), np.sin(a)])
    directions[abs(directions) < 1e-9] = 1e-9
    ranges = np.full(count, 10.)
    for point, size, _ in boxes:
        offset = np.subtract(point[:2], root.point[:2])[:, None]
        radius = np.array(size[:2])[:, None]/2
        first = (offset-radius)/directions
        last = (offset+radius)/directions
        near = np.minimum(first, last).max(axis=0)
        far = np.maximum(first, last).min(axis=0)
        hit = (near >= .1) & (far >= near)
        ranges[hit] = np.minimum(near[hit], ranges[hit])
    assert ranges.max() < 10
    return T["sensor_msgs/msg/LaserScan"](header("laser", t), -pi, pi-step, step, 0., .1, .1, 10.,
                                          ranges.astype(np.float32), np.empty(0, np.float32))


def reference_xy(t):
    # The original route cuts inwards towards a shelf. The executed path
    # keeps its safe 2.3 m radius; LiDAR, odometry, TF and wheels agree.
    margin = .5 * ease((t-4)/1.5) * ease((8-t)/1.5)
    _, theta, _ = course(t)
    return ((2.3-margin)*cos(theta), (2.3-margin)*sin(theta))


def reference_pose(t):
    before, after = reference_xy(t-1e-4), reference_xy(t+1e-4)
    yaw = atan2(after[1]-before[1], after[0]-before[0])
    return Frame((*reference_xy(t), 0), rotation(Z, yaw))


def poses(t, end, length, reference=False):
    pts = [T["geometry_msgs/msg/PoseStamped"](header(MAP, s), (reference_pose(s) if reference else course(s)[0]).pose())
           for s in np.linspace(0, end, length)]
    return T["nav_msgs/msg/Path"](header(MAP, t), pts)


def route_distance(root):
    # Project onto the exact segments published on /plan, in metres.
    plan = np.array([reference_xy(t) for t in np.linspace(0, SECONDS, 65)])
    delta = np.diff(plan, axis=0)
    rel = np.array(root.point[:2]) - plan[:-1]
    fraction = np.sum(rel * delta, axis=1) / np.sum(delta**2, axis=1)
    return float(np.linalg.norm(rel - np.clip(fraction, 0., 1.)[:,None]*delta, axis=1).min())


def twist(v, w):
    vector = T["geometry_msgs/msg/Vector3"]
    return T["geometry_msgs/msg/Twist"](vector(v, 0, 0), vector(0, 0, w))


def amr_messages(t, index, root, boxes):
    _, _, w = course(t)
    v = 2.3*w
    cov = np.zeros(36)
    yield "/odom", T["nav_msgs/msg/Odometry"](header(MAP, t), BASE,
        T["geometry_msgs/msg/PoseWithCovariance"](root.pose(), cov),
        T["geometry_msgs/msg/TwistWithCovariance"](twist(v, w), cov))
    yield "/cmd_vel", twist(v, w)
    yield "/robot/speed", {"speed_mps": v, "angular_rps": w}
    if index % 2 == 0:
        yield "/scan", laser(t, boxes)
    if index % 4 == 0:
        yield "/path", poses(t, t, index//4+1)
    if index % 20 == 0:
        yield "/plan", poses(t, SECONDS, 65, reference=True)
        yield "/map", grid(t, boxes)
        yield "/costmap", grid(t, boxes, True)
    yield "/amr/tracking", {"frame_id": MAP, "deviation_m": route_distance(root),
                            "avoiding_shelf": 4 < t < 8}


def command_lead(t):
    # The second transfer briefly demands the next setpoint earlier.
    # The measured arm and grasped part keep following the same trajectory.
    return .1 + .24*ease((t-11.3)/.7)*ease((12.7-t)/.7)


def arm_messages(t, index, angles, goal, training):
    (_x, _y, z), width, contact, stage = grasp(t)
    force = (14 + .5*sin(5*t)) if contact else 0.
    yield "/gripper", {"width": width, "position": width, "force": force, "contact": contact}
    vector = T["geometry_msgs/msg/Vector3"]
    wrench = T["geometry_msgs/msg/Wrench"](vector(.14*sin(t*3), .12*cos(t*4), -1.2-(2.94 if contact else 0)),
                                            vector(.04*cos(t*2), .03*sin(t*3), .005*sin(t)))
    yield "/wrench", T["geometry_msgs/msg/WrenchStamped"](header("tool0", t), wrench)
    if not training:
        error = angles["shoulder_pan"] - goal["shoulder_pan"]
        yield "/arm/tracking", {"joint": "shoulder_pan", "target_rad": goal["shoulder_pan"],
                                "feedback_rad": angles["shoulder_pan"], "error_rad": error,
                                "lead_ms": round(command_lead(t)*1000), "warning": abs(error) > .34}
    if training:
        yield "/episode", {"episode": 1, "step": index, "steps": SECONDS*RATE+1,
                           "stage": stage if t < SECONDS else "done",
                           "observation": [*angles.values(), z, width, force], "action": list(goal.values()),
                           "reward": 1. if stage in ("retreat", "release") else (.65 if contact else .1),
                           "done": t == SECONDS}


def humanoid_messages(t, frames):
    imu = frames["torso"]
    zero = np.zeros(9)
    vector = T["geometry_msgs/msg/Vector3"]
    yield "/imu", T["sensor_msgs/msg/Imu"](header("torso", t), T["geometry_msgs/msg/Quaternion"](*imu.q), zero,
                                            vector(0., 0., .23*pi/2*cos(pi*t/2)), zero,
                                            vector(0., 0., 9.81), zero)
    shift = max(-1., min(1., -sin(pi*t)/.15))
    left, right = frames["left_foot"].point, frames["right_foot"].point
    yield "/balance", {"header": {"frame_id": BASE}, "center_of_mass": xyz((.027, .087*shift, .867)),
                       "left_foot": xyz(left), "right_foot": xyz(right),
                       "left_contact": bool(left[2] < .1001), "right_contact": bool(right[2] < .1001),
                       "left_force": 243*(1+shift), "right_force": 243*(1-shift)}


def state(t, curve):
    joints = curve(t)
    dt = 1./RATE
    before, after = curve(t-dt), curve(t+dt)
    velocity = np.array([(after[k]-before[k])/(2*dt) for k in joints])
    positions = np.array(list(joints.values()))
    effort = 1.5*velocity + 2.4*np.sin(positions)
    return T["sensor_msgs/msg/JointState"](header(BASE, t), list(joints), positions, velocity, effort)


def scene(t, boxes):
    cubes = [{"pose": pose(*point, 0), "size": xyz(size), "color": rgba(color)}
             for point, size, color in boxes]
    return {"entities": [{"id": "workspace", "timestamp": stamp(t), "frame_id": MAP, "cubes": cubes}]}


def messages(model, index, curve):
    t = index/RATE
    root = course(t)[0] if model.name == "amr" else Frame()
    angles = curve(t)
    command = lambda u: curve(u+(command_lead(u) if model.name == "arm" else .1))
    goal = command(t)
    frames, targets = model.frames(root, angles), model.frames(root, goal)
    assert set(angles) == {j.name for j in model.joints if j.kind != "fixed" and not j.mimic}
    yield "/joint_states", state(t, curve)
    yield "/joint_commands", state(t, command)
    yield "/tf", model.transforms(root, t, angles, False)
    if index == 0:
        yield "/robot_description", T["std_msgs/msg/String"](model.urdf())
        yield "/tf_static", model.transforms(root, t, angles, True)
    if model.name == "amr":
        boxes = warehouse()
        yield from amr_messages(t, index, root, boxes)
    elif model.name == "humanoid":
        boxes = studio()
        yield from humanoid_messages(t, frames)
    else:
        boxes = workcell(t)
        yield from arm_messages(t, index, angles, goal, model.name == "grasp")
        if grasp(t)[2]:
            assert np.allclose(frames["tool0"].point, boxes[4][0], atol=1e-6)
    if index % 2 == 0:
        yield "/scene", scene(t, boxes)
    for side in ("", "left", "right"):
        key = side + "_tool0" if side else "tool0"
        if key not in frames:
            continue
        prefix = f"/{side}" if side else ""
        for topic, data in [("tool_pose", frames), ("target_pose", targets)]:
            yield prefix+"/"+topic, T["geometry_msgs/msg/PoseStamped"](header(BASE, t), data[key].pose())
    if index % 4 == 0 and model.cameras:
        geom = [(Frame(p), sz, color) for p, sz, color in boxes]
        geom.extend((frames[link].compose(local), sz, color) for link, local, sz, color in model.visuals)
        for name, (link, lens) in model.cameras.items():
            rgb, depth = camera_image(geom, frames[link], lens)
            yield f"/camera/{name}/image/compressed", T["sensor_msgs/msg/CompressedImage"](
                header(link, t), "png", np.frombuffer(rgb, np.uint8))
            yield f"/camera/{name}/camera_info", camera_info(link, lens, t)
            if name == "top":
                height, width = depth.shape
                yield "/camera/depth/image", T["sensor_msgs/msg/Image"](
                    header(link, t), height, width, "16UC1", 0, width*2, depth.view(np.uint8).ravel())
                yield "/camera/depth/camera_info", camera_info(link, lens, t)


def generate(model, curve, dest, cli):
    with tempfile.TemporaryDirectory() as temp:
        recording = Path(temp, model.name + ".mcap")
        with recording.open("wb") as handle:
            writer = Writer(handle, compression=CompressionType.ZSTD)
            writer.start(profile="ros2", library="xvdata synth")
            schemas, channels = {}, {}
            for index in range(SECONDS*RATE+1):
                for topic, msg in messages(model, index, curve):
                    is_json = isinstance(msg, dict)
                    name = ("foxglove.SceneUpdate" if topic == "/scene" else "json") if is_json else msg.__msgtype__
                    if name not in schemas:
                        schemas[name] = writer.register_schema(
                            name, "json" if is_json else "ros2msg",
                            b"" if is_json else TS.generate_msgdef(name)[0].encode())
                    if topic not in channels:
                        channels[topic] = writer.register_channel(topic, "json" if is_json else "cdr", schemas[name])
                    stamp_ns = ns(index/RATE)
                    payload = js(msg) if is_json else TS.serialize_cdr(msg, name)
                    writer.add_message(channels[topic], stamp_ns, payload, stamp_ns)
            writer.finish()
        output = dest / model.name
        subprocess.run([cli, "convert", recording, "-o", output], check=True)
        (output/"robot.urdf").write_text(model.urdf(), encoding="utf-8")
        subprocess.run([cli, "validate", output], check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("output", type=Path)
    parser.add_argument("--cli", type=Path, default=Path("target/release/xvdata"))
    parser.add_argument("--only", choices=SAMPLES)
    args = parser.parse_args()
    if not args.cli.is_file() and not shutil.which(str(args.cli)):
        parser.error("build xvdata first or pass --cli")
    projects = {"amr": (amr_model(), wheel_angles), "arm": (arm_model(False), arm_angles),
                "grasp": (arm_model(True), arm_angles), "humanoid": (humanoid_model(), humanoid_angles)}
    for name in [args.only] if args.only else SAMPLES:
        if (args.output/name).exists():
            parser.error(str(args.output/name) + " already exists, choose another output directory")
    args.output.mkdir(parents=True, exist_ok=True)
    for name, (model, curve) in projects.items():
        if not args.only or name == args.only:
            generate(model, curve, args.output, args.cli)


if __name__ == "__main__":
    main()
