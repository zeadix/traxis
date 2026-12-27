"""Read-only subscriptions. Never advertise publishers or change device parameters."""
import json
import struct
import time


def descriptor(topic, name, encoding, schema="", schema_encoding=""):
    return dict(topic=topic, schemaName=name, encoding=encoding, schema=schema,
                schemaEncoding=schema_encoding or encoding)


def topic_qos(rules):
    """Validate native ROS 2 overrides before opening any subscriptions."""
    if not isinstance(rules, dict) or len(rules) > 4096:
        raise ValueError("expected a QoS object keyed by topic")
    for name, rule in rules.items():
        if (not isinstance(name, str) or not name.startswith("/") or not isinstance(rule, dict)
                or not rule or set(rule)-{"reliability", "durability", "depth"}
                or rule.get("reliability", "auto") not in ("auto", "reliable", "best-effort")
                or rule.get("durability", "auto") not in ("auto", "transient-local", "volatile")
                or type(rule.get("depth", 1)) is not int or not 1 <= rule.get("depth", 1) <= 65536):
            raise ValueError("invalid QoS for " + str(name))
    return rules


def qos_for(config, topic):
    static = topic.endswith("/tf_static")
    rule = getattr(config, "topic_qos", {}).get(topic, {})
    reliability = rule.get("reliability", config.qos)
    durability = rule.get("durability", "auto")
    if reliability == "auto":
        reliability = "reliable" if static else "best-effort"
    if durability == "auto":
        durability = "transient-local" if static else "volatile"
    return dict(reliability=reliability, durability=durability, depth=rule.get("depth", config.depth))


def drop_unselected(config, subscriptions, release):
    for name in list(subscriptions):
        if not config.wants(name):
            release(subscriptions.pop(name))


def ros2(config, emit, stop):
    import rclpy
    from rclpy.context import Context
    from rclpy.executors import SingleThreadedExecutor
    from rclpy.qos import QoSProfile, ReliabilityPolicy, DurabilityPolicy
    from rosidl_runtime_py.utilities import get_message
    from rosidl_runtime_py import get_interface_path
    from pathlib import Path
    context = Context()
    context.init(args=[])
    node = rclpy.create_node("traxis_recorder", context=context, enable_rosout=False,
                             start_parameter_services=False)
    executor = SingleThreadedExecutor(context=context)
    executor.add_node(node)
    subscriptions = {}
    try:
        scan = 0
        while not stop.is_set() and context.ok():
            if time.monotonic() >= scan:
                scan = time.monotonic() + 1
                drop_unselected(config, subscriptions, node.destroy_subscription)
                for topic, types in node.get_topic_names_and_types():
                    if topic in subscriptions or not config.wants(topic):
                        continue
                    if len(types) != 1:
                        raise ValueError(f"ambiguous message type for {topic}")
                    name = types[0]
                    cls = get_message(name)
                    schema = Path(get_interface_path(name))
                    desc = descriptor(topic, name, "cdr", schema.read_text(),
                                      "ros2idl" if schema.suffix == ".idl" else "ros2msg")
                    emit(desc)
                    spec = qos_for(config, topic)
                    qos = QoSProfile(depth=spec["depth"],
                        reliability=(ReliabilityPolicy.RELIABLE if spec["reliability"] == "reliable"
                                     else ReliabilityPolicy.BEST_EFFORT),
                        durability=(DurabilityPolicy.TRANSIENT_LOCAL if spec["durability"] == "transient-local"
                                    else DurabilityPolicy.VOLATILE))
                    def receive(d):
                        def callback(payload, info=None):
                            publish = getattr(info, "source_timestamp", 0)
                            emit(d, payload, time.time_ns(), publish if publish > 0 else None)
                        return callback
                    subscriptions[topic] = node.create_subscription(cls, topic, receive(desc), qos, raw=True)
            executor.spin_once(timeout_sec=.1)
    finally:
        executor.shutdown()
        node.destroy_node()
        context.try_shutdown()


def ros1(config, emit, stop):
    import rospy
    import roslib.message
    rospy.init_node("traxis_recorder", anonymous=True, disable_signals=True, disable_rosout=True)
    subscriptions = {}
    try:
        while not stop.is_set() and not rospy.is_shutdown():
            drop_unselected(config, subscriptions, lambda sub: sub.unregister())
            for topic, name in rospy.get_published_topics():
                if topic in subscriptions or not config.wants(topic):
                    continue
                cls = roslib.message.get_message_class(name)
                if not cls:
                    raise ValueError("missing ROS message package " + name)
                desc = descriptor(topic, name, "ros1", cls._full_text, "ros1msg")
                emit(desc)
                subscriptions[topic] = rospy.Subscriber(
                    topic, rospy.AnyMsg, lambda m, d=desc: emit(d, bytes(m._buff), time.time_ns()),
                    queue_size=config.depth, buff_size=16 << 20)
            stop.wait(1)
    finally:
        for sub in subscriptions.values():
            sub.unregister()


def bridge(config, emit, stop):
    # websockets >= 12. Rebuild the subscription table after every handshake.
    from websockets.sync.client import connect
    from websockets.exceptions import ConnectionClosed
    fox = config.source == "foxglove"
    protocols = ["foxglove.websocket.v1"] if fox else None
    delay = .5
    while not stop.is_set():
        known = {}
        subscribed = set()
        try:
            with connect(config.connect, subprotocols=protocols, max_size=128 << 20,
                         open_timeout=5, close_timeout=1) as socket:
                def send(**obj):
                    socket.send(json.dumps(obj))
                scan = reconcile_at = 0
                while not stop.is_set():
                    if not fox and time.monotonic() >= scan:
                        send(op="call_service", service="/rosapi/topics", id="traxis-topics", args={})
                        scan = time.monotonic() + 3
                    # Do this on discovery and at a bounded rate, never per frame.
                    if time.monotonic() >= reconcile_at:
                        reconcile_at = time.monotonic() + .25
                        desired = {key for key, ch in known.items() if config.wants(ch["topic"])}
                        removed, added = subscribed-desired, desired-subscribed
                        if fox:
                            if removed:
                                send(op="unsubscribe", subscriptionIds=sorted(removed))
                            if added:
                                send(op="subscribe", subscriptions=[{"id": i, "channelId": i} for i in sorted(added)])
                        else:
                            for topic in removed:
                                send(op="unsubscribe", topic=topic)
                            for topic in added:
                                send(op="subscribe", topic=topic, type=known[topic]["schemaName"])
                        subscribed = desired
                    try:
                        frame = socket.recv(timeout=.25)
                    except TimeoutError:
                        continue
                    delay = .5
                    if isinstance(frame, bytes):
                        if fox and len(frame) >= 13 and frame[0] == 1:
                            channel, ts = struct.unpack_from("<IQ", frame, 1)
                            if channel in known:
                                emit(known[channel], frame[13:], ts)
                        continue
                    obj = json.loads(frame)
                    if fox and obj.get("op") == "advertise":
                        reconcile_at = 0
                        for channel in obj["channels"]:
                            ident = channel["id"]
                            if config.accept(channel["topic"]) and ident not in known:
                                known[ident] = channel
                                emit(channel)
                    elif fox and obj.get("op") == "unadvertise":
                        for ident in obj["channelIds"]:
                            known.pop(ident, None)
                            subscribed.discard(ident)
                    elif not fox and obj.get("op") == "service_response" and obj.get("id") == "traxis-topics":
                        reconcile_at = 0
                        values = obj["values"]
                        for topic, name in zip(values["topics"], values["types"]):
                            if config.accept(topic) and topic not in known:
                                known[topic] = descriptor(topic, name, "json")
                                emit(known[topic])
                    elif not fox and obj.get("op") == "publish" and obj["topic"] in known:
                        emit(known[obj["topic"]], json.dumps(obj["msg"], separators=(",", ":")).encode(), time.time_ns())
        except (ConnectionClosed, OSError):
            if stop.is_set():
                break
            config.reconnects += 1
            stop.wait(delay)
            delay = min(5, delay * 2)


def synthetic(config, emit, stop):
    desc = descriptor("/demo", "Demo", "json")
    if not config.accept("/demo"):
        raise ValueError("synthetic provides /demo only")
    emit(desc)
    i = 0
    while not stop.wait(.02):
        emit(desc, json.dumps({"seq": i}).encode(), time.time_ns())
        i += 1


SOURCES = dict(ros1=ros1, ros2=ros2, foxglove=bridge, rosbridge=bridge, synthetic=synthetic)
