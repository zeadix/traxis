import type { Channel } from "../review";

export const lifecycleEncoding = (channel: Channel) => /^(json|ros1|cdr|protobuf)$/i.test(channel.encoding);
