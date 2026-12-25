# Live connections

The viewer can show data while it is being produced. It connects to three kinds of WebSocket servers, and subscribes only to the topics you pick: a topic that is not subscribed costs no bandwidth.

| Connection | Typical address | What flows |
| --- | --- | --- |
| rosbridge | `ws://host:9090` | rosbridge's JSON protocol |
| Foxglove Bridge | `ws://host:8765` | The Foxglove WebSocket protocol, binary frames |
| XVP live stream | `ws://host:9199/xvp` | XVP blocks and incremental indexes, the same format as a package |

## Connecting

1. Open **Open → Live connection**.
2. Choose the kind of connection, enter the address and click **Connect**.

   Use **Tools → Live connection** to manage subscriptions in a separate window.
3. Once the topic list arrives, tick the topics to subscribe to. A topic that is not in the list can be subscribed by typing its name and type.

Messages are fed into the workspace as they arrive, so panels bound to live topics, such as the 3D scene, the image panel and the log panel, update while data comes in.

## Pause, review and media

The workspace follows message timestamps. Pause or seek to inspect retained data. Play resumes at the latest message. Dynamic TF uses transform stamps with message time as a fallback. The fixed frame can be any connected frame. Static transforms persist by child frame.

Each topic retains up to 2,000 samples over 30 seconds. A shared 16 MiB raw message budget evicts old samples under pressure. Large frames shorten history. Messages larger than the budget are dropped. The status bar reports raw bytes, excluding decoded objects, canvases and GPU allocations.

| Panel | Supported formats |
| --- | --- |
| Image | ROS Image and CompressedImage, Protobuf RawImage and CompressedImage. Live CDR and Protobuf CompressedVideo use H.264 Annex B with one frame per message and SPS and PPS on keyframes. Review searches up to 120 frames for a keyframe |
| 3D | ROS 2 CDR PointCloud2. Subscribe to TF when the sensor frame differs from the fixed frame |
| Audio | CDR or Protobuf RawAudio with interleaved little-endian pcm-s16. Enable audio manually to schedule continuous live blocks. Complete WAV messages can also be replayed |

## Publishing, services and parameters

Use authorized test environments. Foxglove Bridge must advertise the relevant capabilities. ROS 2 CDR publishing supports std_msgs/msg/String and geometry_msgs/msg/Twist. Services support std_srvs/srv/Trigger and SetBool. Use fully qualified parameter names such as `/xv_roundtrip.marker`. Read the value back after a change. A local ROS 2 Humble and Foxglove Bridge 3.3.0 test verified a String round trip, Trigger and parameter writes and reads.

Hold-to-drive controls for Twist start disabled. Check the topic before enabling them. Hold a direction button with the pointer or focus it and hold Space. Release requests zero velocity. Window blur or Escape also disables the controls. A disconnected browser cannot guarantee delivery. Configure independent receiver timeouts and stopping mechanisms. The controls have only been tested against a simulated receiver.

## About the three connections

**rosbridge** (`rosbridge_server`) speaks JSON over WebSocket. Subscribing is `{"op":"subscribe","topic":"…"}`; messages arrive base64-encoded in JSON mode or as CBOR in binary mode.

**Foxglove Bridge** (`foxglove_bridge`) uses the Foxglove WebSocket protocol. After the connection is made the server advertises its channels with their schemas definitions; the viewer asks for the channels it wants and decodes the message payloads with the advertised definitions.

**XVP live stream** is traxis's own protocol, defined in the [format specification](/reference/format). The server sends the same blocks as a package plus incremental index records, and the viewer reads them with the same code it uses for a package, so playback features keep working on live data. The repository includes the xvp-agent capture and forwarding tool.

Both `rosbridge_server` and `foxglove_bridge` are separate projects; see their own documentation for how to run them.

## Mixed content

A page loaded over `https://` cannot open a `ws://` connection: the browser blocks it. If the viewer is served over HTTPS, the WebSocket has to be `wss://`, usually through a reverse proxy in front of the robot or ROS host.

## Devices and recording

Install the Linux agent and load your ROS environment. Supply an independent random management token with at least 24 characters when prompted. Forward the local port over SSH or use an HTTPS proxy for remote access.

```bash
source /opt/ros/humble/setup.bash
read -rs TRAXIS_AGENT_TOKEN
export TRAXIS_AGENT_TOKEN
traxis-agent manage --source ros2 --origin http://localhost:5183 -o ./captures
```

Select **Record** in the top bar. Use `http://127.0.0.1:9121` and the token. The allowed origin must match the viewer origin exactly. Search and check topics or leave all unchecked to record every permitted topic. Set the time and size limits, then start recording. Saving an event captures up to 30 seconds on either side by default, subject to the buffer limit. Stop to open or download the recording from history. Disconnecting leaves the device running. Tokens stay in memory.
