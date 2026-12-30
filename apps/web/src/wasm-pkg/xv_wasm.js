/* @ts-self-types="./xv_wasm.d.ts" */

/**
 * 打开的 XVP 包（内存字节源）。
 */
export class XvpPackage {
    static __wrap(ptr) {
        const obj = Object.create(XvpPackage.prototype);
        obj.__wbg_ptr = ptr;
        XvpPackageFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        XvpPackageFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_xvppackage_free(ptr, 0);
    }
    /**
     * 写入一个实时块（BLOCK 消息载荷）：按 pack 内绝对偏移落到内存 pack。
     * 偏移空洞用 0 填充（块按序到达时无空洞）。
     * @param {string} pack_path
     * @param {number} offset
     * @param {Uint8Array} bytes
     */
    add_block(pack_path, offset, bytes) {
        const ptr0 = passStringToWasm0(pack_path, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        wasm.xvppackage_add_block(this.__wbg_ptr, ptr0, len0, offset, ptr1, len1);
    }
    /**
     * 按需补充 pack 字节（远程渐进加载）。超出预算时自动 LRU 淘汰。
     * @param {string} path
     * @param {Uint8Array} bytes
     */
    add_pack(path, bytes) {
        const ptr0 = passStringToWasm0(path, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        wasm.xvppackage_add_pack(this.__wbg_ptr, ptr0, len0, ptr1, len1);
    }
    /**
     * 装载稀疏 pack 的连续页：startPage 起、bytes 为这些页拼接的数据（末页可短）。
     * 返回装载的字节数。写入后若稀疏页总量超出预算，按滑动窗口回收（本次写入的页受保护）。
     * @param {string} path
     * @param {number} start_page
     * @param {Uint8Array} bytes
     * @returns {number}
     */
    add_pack_pages(path, start_page, bytes) {
        const ptr0 = passStringToWasm0(path, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.xvppackage_add_pack_pages(this.__wbg_ptr, ptr0, len0, start_page, ptr1, len1);
        return ret;
    }
    /**
     * Supply an authentic, timestamped transform from before the current MCAP window.
     * @param {number} channel_id
     * @param {bigint} log_time_ns
     * @param {Uint8Array} data
     */
    add_tf_history(channel_id, log_time_ns, data) {
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.xvppackage_add_tf_history(this.__wbg_ptr, channel_id, log_time_ns, ptr0, len0);
    }
    /**
     * 应用增量索引（XVIDXS001，规范 §7.2）：重放并合并到当前索引。
     * 返回本次应用/跳过的记录数（流式截断容忍）。
     * @param {Uint8Array} bytes
     * @returns {string}
     */
    apply_index_delta(bytes) {
        let deferred3_0;
        let deferred3_1;
        try {
            const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.xvppackage_apply_index_delta(this.__wbg_ptr, ptr0, len0);
            var ptr2 = ret[0];
            var len2 = ret[1];
            if (ret[3]) {
                ptr2 = 0; len2 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred3_0 = ptr2;
            deferred3_1 = len2;
            return getStringFromWasm0(ptr2, len2);
        } finally {
            wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * 按块懒加载是否开启（loader 据此决定 pack 是整包装载还是只声明）。
     * @returns {boolean}
     */
    get block_lazy() {
        const ret = wasm.xvppackage_block_lazy(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * 结构化轨某块的消息 JSON（调试/原始面板用；大消息建议走二进制接口）。
     * @param {number} block_index
     * @returns {string}
     */
    block_messages_json(block_index) {
        let deferred2_0;
        let deferred2_1;
        try {
            const ret = wasm.xvppackage_block_messages_json(this.__wbg_ptr, block_index);
            var ptr1 = ret[0];
            var len1 = ret[1];
            if (ret[3]) {
                ptr1 = 0; len1 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * 这个通道在时刻 time_ns 所在的数据块现在读不到（未声明 / 稀疏缺页）。只看索引，极轻——
     * 预热前先问它：数据都在，就不必把面板的查询再重跑一遍。
     * 通道不存在 / 未入轨 / 视频轨返回 false（查询自己会给出明确的错误）。
     * @param {number} channel_id
     * @param {number} time_ns
     * @returns {boolean}
     */
    channel_block_missing(channel_id, time_ns) {
        const ret = wasm.xvppackage_channel_block_missing(this.__wbg_ptr, channel_id, time_ns);
        return ret !== 0;
    }
    /**
     * @returns {number}
     */
    channel_count() {
        const ret = wasm.xvppackage_channel_count(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * 某通道所在轨在 [t0,t1] 内的数据量：{"blocks","bytes","messages"}——字节数与消息数按整块算（含同轨的其它通道）。
     * 通道不存在 / 未入轨返回全 0。
     * @param {number} channel_id
     * @param {number} t0
     * @param {number} t1
     * @returns {string}
     */
    channel_window_stats_json(channel_id, t0, t1) {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.xvppackage_channel_window_stats_json(this.__wbg_ptr, channel_id, t0, t1);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * 通道清单（JSON 数组：[{id,topic,encoding,trackId,kind,schemaName}]）。
     * @returns {string}
     */
    channels_json() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.xvppackage_channels_json(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Called only on an automatic forward transition within the same file.
     * A fresh open, seek or loop does not inherit the previous playhead.
     * @param {XvpPackage} previous
     * @param {number} boundary_ns
     */
    continue_mcap(previous, boundary_ns) {
        _assertClass(previous, XvpPackage);
        wasm.xvppackage_continue_mcap(this.__wbg_ptr, previous.__wbg_ptr, boundary_ns);
    }
    /**
     * 一条视频轨已装载（GOP 字节齐全）的时间段，供缓冲前沿显示：[[起 ns, 止 ns], ...]，相邻段合并。
     * 按 GOP 走。曾由 TS 侧对每一帧各查一次 GOP（当时那次查询还是平方级）：一小时的录制每轨两万多帧，
     * 一次刷新要算几十秒，而请求每秒一个——worker 被占满，视频帧请求永远排不上队。
     * @param {number} track_id
     * @returns {string}
     */
    covered_spans_json(track_id) {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.xvppackage_covered_spans_json(this.__wbg_ptr, track_id);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * 声明一个稀疏 pack（E1 原型）：总长与页大小已知，页数据随后按需装载。
     * 已存在（稠密或稀疏）时不动。
     * @param {string} path
     * @param {number} total_len
     * @param {number} page_size
     */
    declare_pack(path, total_len, page_size) {
        const ptr0 = passStringToWasm0(path, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.xvppackage_declare_pack(this.__wbg_ptr, ptr0, len0, total_len, page_size);
    }
    /**
     * @param {number} channel_id
     * @param {string} topic
     * @param {number} t
     * @param {string} encoding
     * @param {string} schema
     * @param {Uint8Array} data
     * @returns {Uint8Array}
     */
    decode_live_image(channel_id, topic, t, encoding, schema, data) {
        const ptr0 = passStringToWasm0(topic, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(encoding, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(schema, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len3 = WASM_VECTOR_LEN;
        const ret = wasm.xvppackage_decode_live_image(this.__wbg_ptr, channel_id, ptr0, len0, t, ptr1, len1, ptr2, len2, ptr3, len3);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v5 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v5;
    }
    /**
     * ROS 消息解码：按通道 schema 的 .msg 定义把 CDR 字节解成 JSON。
     * 返回 JSON：{type, frameId?, value, schemaLines}
     * schema 编码必须是 ros2msg/ros1msg（其它编码返回错误）。
     * K3：独立 ROS 消息解码（实时流用）——schema 定义 + wire 编码 + 负载字节 → JSON 值。
     * encoding: 消息编码（cdr/ros1）；schema_encoding: 定义编码（ros2msg/ros1msg）；
     * schema_text: 消息定义全文；type_name: 类型名；data: 负载字节。
     * @param {string} encoding
     * @param {string} schema_encoding
     * @param {string} schema_text
     * @param {string} type_name
     * @param {Uint8Array} data
     * @returns {string}
     */
    decode_live_message(encoding, schema_encoding, schema_text, type_name, data) {
        let deferred7_0;
        let deferred7_1;
        try {
            const ptr0 = passStringToWasm0(encoding, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(schema_encoding, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(schema_text, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(type_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
            const len4 = WASM_VECTOR_LEN;
            const ret = wasm.xvppackage_decode_live_message(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4);
            var ptr6 = ret[0];
            var len6 = ret[1];
            if (ret[3]) {
                ptr6 = 0; len6 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred7_0 = ptr6;
            deferred7_1 = len6;
            return getStringFromWasm0(ptr6, len6);
        } finally {
            wasm.__wbindgen_free(deferred7_0, deferred7_1, 1);
        }
    }
    /**
     * @param {Uint8Array} data
     * @returns {Uint8Array}
     */
    decode_live_pointcloud2(data) {
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.xvppackage_decode_live_pointcloud2(this.__wbg_ptr, ptr0, len0);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v2;
    }
    /**
     * @returns {number}
     */
    end_time_ns() {
        const ret = wasm.xvppackage_end_time_ns(this.__wbg_ptr);
        return ret;
    }
    /**
     * 帧数。
     * @param {number} track_id
     * @returns {number}
     */
    frame_count(track_id) {
        const ret = wasm.xvppackage_frame_count(this.__wbg_ptr, track_id);
        return ret >>> 0;
    }
    /**
     * 视频轨在帧表里的起始下标（`frame_pts` / `frame_is_keyframe` 用的是全包统一的帧下标）。
     * @param {number} track_id
     * @returns {number}
     */
    frame_first(track_id) {
        const ret = wasm.xvppackage_frame_first(this.__wbg_ptr, track_id);
        return ret >>> 0;
    }
    /**
     * 帧是否关键帧。
     * @param {number} frame_index
     * @returns {boolean}
     */
    frame_is_keyframe(frame_index) {
        const ret = wasm.xvppackage_frame_is_keyframe(this.__wbg_ptr, frame_index);
        return ret !== 0;
    }
    /**
     * 帧 pts（纳秒）。
     * @param {number} frame_index
     * @returns {number}
     */
    frame_pts(frame_index) {
        const ret = wasm.xvppackage_frame_pts(this.__wbg_ptr, frame_index);
        return ret;
    }
    /**
     * 一帧自己的字节在 pack 里的区间：`{"path","offset","length"}`（GOP 起点 + 帧在 GOP 内的偏移）。
     * N5：TS 侧据此只取这一帧所在的页，不等整个 GOP。
     * @param {number} frame_index
     * @returns {string}
     */
    frame_range_for_frame(frame_index) {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.xvppackage_frame_range_for_frame(this.__wbg_ptr, frame_index);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * 裁剪缓冲：丢弃指定时间之前的块（内存上限控制）。
     * 返回丢弃的块数。
     * @param {number} time_ns
     * @returns {number}
     */
    gc_blocks_before(time_ns) {
        const ret = wasm.xvppackage_gc_blocks_before(this.__wbg_ptr, time_ns);
        return ret >>> 0;
    }
    /**
     * 帧所属 GOP 的首帧下标（即关键帧；解码起点）。
     * @param {number} frame_index
     * @returns {number}
     */
    gop_first_frame(frame_index) {
        const ret = wasm.xvppackage_gop_first_frame(this.__wbg_ptr, frame_index);
        return ret >>> 0;
    }
    /**
     * 帧所在 GOP 的 pack 区间（E1：TS 侧据此按页拉取）。
     * @param {number} frame_index
     * @returns {string}
     */
    gop_range_for_frame(frame_index) {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.xvppackage_gop_range_for_frame(this.__wbg_ptr, frame_index);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * 包是否已有该 pack 数据。
     * @param {string} path
     * @returns {boolean}
     */
    has_pack(path) {
        const ptr0 = passStringToWasm0(path, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.xvppackage_has_pack(this.__wbg_ptr, ptr0, len0);
        return ret !== 0;
    }
    /**
     * 图像通道在时刻 t 的最新消息 → JSON {frameId, format, size, base64, width, height, pixelEncoding}，
     * 前端把 base64 解成 Blob 直接喂 <img>。大图走 [`XvpPackage::image_message_bytes`]：那条不过 base64。
     * @param {number} channel_id
     * @param {number} time_ns
     * @returns {string}
     */
    image_message(channel_id, time_ns) {
        let deferred2_0;
        let deferred2_1;
        try {
            const ret = wasm.xvppackage_image_message(this.__wbg_ptr, channel_id, time_ns);
            var ptr1 = ret[0];
            var len1 = ret[1];
            if (ret[3]) {
                ptr1 = 0; len1 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * 图像通道在时刻 t 的最新消息，字节直通：
     * `[u32 小端：JSON 头的长度][JSON 头][图像字节]`。JSON 头同 image_message，只是没有 base64。
     * wasm-bindgen 把 `Vec<u8>` 交成 Uint8Array（一次拷贝），前端把图像那一段做成 Blob——
     * 原先一帧原始图像要 base64（体积 ×1.33）再裹进 JSON，1080p 一帧 8 MB 的字符串。
     * @param {number} channel_id
     * @param {number} time_ns
     * @returns {Uint8Array}
     */
    image_message_bytes(channel_id, time_ns) {
        const ret = wasm.xvppackage_image_message_bytes(this.__wbg_ptr, channel_id, time_ns);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * 时刻 t 的最新消息 logTime（只查索引，极轻量；用于"消息没变就别重新解析"）。
     *
     * 快路径：块二级索引按通道二分，零解压、零消息解析（此前每次调用都会
     * 解压该通道整块的全部 cell，是 3D 面板多通道播放掉帧的主因）。
     * @param {number} channel_id
     * @param {number} time_ns
     * @returns {number}
     */
    latest_log_time(channel_id, time_ns) {
        const ret = wasm.xvppackage_latest_log_time(this.__wbg_ptr, channel_id, time_ns);
        return ret;
    }
    /**
     * 当前索引摘要（实时面板显示）。
     * @returns {string}
     */
    live_stats_json() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.xvppackage_live_stats_json(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * 解析 manifest.json（v2+ 格式）。容错：缺字段/旧 manifest 直接成功且注入为空。
     * @param {Uint8Array} manifest_bytes
     */
    load_manifest(manifest_bytes) {
        const ptr0 = passArray8ToWasm0(manifest_bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.xvppackage_load_manifest(this.__wbg_ptr, ptr0, len0);
    }
    /**
     * 日志面板：回扫当前块（含前 1 块）收集通道消息文本。
     * 返回 JSON：{messages:[{t,text,size,level}], scanned:N}；level（debug/info/warn/error/fatal）
     * 只在认出消息形状时给（见 logs.rs），前端没有它就按正文猜。
     * @param {number} channel_id
     * @param {number} time_ns
     * @param {number} max
     * @returns {string}
     */
    log_messages(channel_id, time_ns, max) {
        let deferred2_0;
        let deferred2_1;
        try {
            const ret = wasm.xvppackage_log_messages(this.__wbg_ptr, channel_id, time_ns, max);
            var ptr1 = ret[0];
            var len1 = ret[1];
            if (ret[3]) {
                ptr1 = 0; len1 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * 数值 API 统一 f64：wasm-bindgen 对 u64 返回 BigInt，
     * JS 侧与 Number 混算易出错；UI 用 f64（纳秒 > 2^53 的精度损失 ~0.1ns 可接受）。
     * @returns {number}
     */
    message_count() {
        const ret = wasm.xvppackage_message_count(this.__wbg_ptr);
        return ret;
    }
    /**
     * [offset, offset+len) 里缺失的页号（JSON 数组）。稠密 pack 返回空数组。
     * @param {string} path
     * @param {number} offset
     * @param {number} len
     * @returns {string}
     */
    missing_pages(path, offset, len) {
        let deferred2_0;
        let deferred2_1;
        try {
            const ptr0 = passStringToWasm0(path, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.xvppackage_missing_pages(this.__wbg_ptr, ptr0, len0, offset, len);
            deferred2_0 = ret[0];
            deferred2_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * 打开包：传入 index.bin 全量字节 + 各 pack 字节（键为包内相对路径）。
     * JS 侧负责：manifest 检查 -> index.bin 下载 -> pack 按需下载后重新调用
     * `add_pack` 或在此处全量提供。
     * @param {Uint8Array} index_bytes
     */
    constructor(index_bytes) {
        const ptr0 = passArray8ToWasm0(index_bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.xvppackage_new(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        XvpPackageFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * 创建空包（流式实时读取用）；后续用 apply_index_delta + add_block 填充。
     * @returns {XvpPackage}
     */
    static new_live() {
        const ret = wasm.xvppackage_new_live();
        return XvpPackage.__wrap(ret);
    }
    /**
     * 登记播放头：某轨当前解码到的帧。滑动窗口回收以它为锚——取页路径在拉取**之前**登记，
     * 这样 seek 到新位置时旧窗口立即失效，新位置附近（当前 GOP + 预取 + 回看）受保护。
     * @param {number} frame_index
     */
    note_playhead(frame_index) {
        wasm.xvppackage_note_playhead(this.__wbg_ptr, frame_index);
    }
    /**
     * 结构化通道在时刻 t 的最新消息（Raw 面板）：JSON 含 base64 数据。
     * 数值序列提取（Plot 面板）：
     * path = "__size" 为消息尺寸曲线（任何通道可用）；
     * 其他 path 按 JSON 字段路径提取（a.b.0.c，数组用数字下标），仅 json 编码消息。
     *
     * 稀疏包缺页时把查询范围内缺的块一次登记完再报错（见 take_faults_json），
     * 调用方按页取回后重跑，不必每缺一块一个来回。
     *
     * max_blocks > 0 且窗口内的块比它多时只读均匀抽取的这么多块（首尾都在），结果多出
     * sampled / blocksRead / blocksTotal——概览曲线不必读完整条轨，传输量有界。
     * @param {number} channel_id
     * @param {number} t0
     * @param {number} t1
     * @param {string} path
     * @param {string} filter
     * @param {number} max_blocks
     * @returns {string}
     */
    numeric_series(channel_id, t0, t1, path, filter, max_blocks) {
        let deferred4_0;
        let deferred4_1;
        try {
            const ptr0 = passStringToWasm0(path, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(filter, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            const ret = wasm.xvppackage_numeric_series(this.__wbg_ptr, channel_id, t0, t1, ptr0, len0, ptr1, len1, max_blocks);
            var ptr3 = ret[0];
            var len3 = ret[1];
            if (ret[3]) {
                ptr3 = 0; len3 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred4_0 = ptr3;
            deferred4_1 = len3;
            return getStringFromWasm0(ptr3, len3);
        } finally {
            wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
        }
    }
    /**
     * 当前 pack 缓存占用（字节）与预算。
     * @returns {string}
     */
    pack_budget_stats() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.xvppackage_pack_budget_stats(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * 稀疏 pack 的已装载字节区间（E6 缓冲前沿可视化）：合并相邻页成
     * [[start,end],...]（字节区间，含头不含尾）。稠密/未声明的 pack 返回空数组。
     * @param {string} path
     * @returns {string}
     */
    pack_coverage(path) {
        let deferred2_0;
        let deferred2_1;
        try {
            const ptr0 = passStringToWasm0(path, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.xvppackage_pack_coverage(this.__wbg_ptr, ptr0, len0);
            deferred2_0 = ret[0];
            deferred2_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * 按需加载：给定通道 id 列表，返回这些通道所在轨道需要的 pack 文件路径（JSON 数组）。
     * 前端据当前布局绑定的面板通道调用，只下载用得到的 pack。
     * @param {Uint16Array} channel_ids
     * @returns {string}
     */
    pack_paths_for_channels(channel_ids) {
        let deferred2_0;
        let deferred2_1;
        try {
            const ptr0 = passArray16ToWasm0(channel_ids, wasm.__wbindgen_malloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.xvppackage_pack_paths_for_channels(this.__wbg_ptr, ptr0, len0);
            deferred2_0 = ret[0];
            deferred2_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * 需要的 pack 文件名（用于 JS 侧预取决策）。
     * @returns {string}
     */
    pack_paths_json() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.xvppackage_pack_paths_json(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * pack 已装载字节数（稀疏）；稠密 pack 返回整包大小。
     * @param {string} path
     * @returns {number}
     */
    pack_resident_bytes(path) {
        const ptr0 = passStringToWasm0(path, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.xvppackage_pack_resident_bytes(this.__wbg_ptr, ptr0, len0);
        return ret;
    }
    /**
     * Only copy a cached delta if it fits the remaining compressed packet budget.
     * @param {number} frame_index
     * @param {number} remaining
     * @returns {Uint8Array | undefined}
     */
    peek_video_delta(frame_index, remaining) {
        const ret = wasm.xvppackage_peek_video_delta(this.__wbg_ptr, frame_index, remaining);
        let v1;
        if (ret[0] !== 0) {
            v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * Speculative access must not register a fault, move the eviction
     * window, or promote speculative pages over a real playback read.
     * @param {number} frame_index
     * @returns {Uint8Array | undefined}
     */
    peek_video_keyframe(frame_index) {
        const ret = wasm.xvppackage_peek_video_keyframe(this.__wbg_ptr, frame_index);
        let v1;
        if (ret[0] !== 0) {
            v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * 点云通道在时刻 t 的最新消息：foxglove.PointCloud（protobuf）/
     * sensor_msgs/PointCloud2（CDR）→ 小端 u32 头长度 + JSON 元数据 + 原始点字节。
     * @param {number} channel_id
     * @param {number} time_ns
     * @returns {Uint8Array}
     */
    pointcloud_framed(channel_id, time_ns) {
        const ret = wasm.xvppackage_pointcloud_framed(this.__wbg_ptr, channel_id, time_ns);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * 预热：把这些通道在时刻 time_ns 所在的数据块登记为缺页（只登记；返回值与 take_faults_json 同形，
     * 取走即清）。调用方按页取回后，面板对这些通道的点查询就不必先失败一次。只看索引，不读数据。
     * @param {Uint16Array} channel_ids
     * @param {number} time_ns
     * @returns {string}
     */
    prefetch_channel_blocks_json(channel_ids, time_ns) {
        let deferred2_0;
        let deferred2_1;
        try {
            const ptr0 = passArray16ToWasm0(channel_ids, wasm.__wbindgen_malloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.xvppackage_prefetch_channel_blocks_json(this.__wbg_ptr, ptr0, len0, time_ns);
            deferred2_0 = ret[0];
            deferred2_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * 查询面板：在 [t0,t1] 内按 xv-query 表达式过滤某通道消息。
     * 返回 JSON：{total, matched, messages:[{t,size,base64}]}（≤ limit 条，按时间升序）。
     * @param {number} channel_id
     * @param {number} t0
     * @param {number} t1
     * @param {string} filter
     * @param {number} limit
     * @returns {string}
     */
    query_messages(channel_id, t0, t1, filter, limit) {
        let deferred3_0;
        let deferred3_1;
        try {
            const ptr0 = passStringToWasm0(filter, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.xvppackage_query_messages(this.__wbg_ptr, channel_id, t0, t1, ptr0, len0, limit);
            var ptr2 = ret[0];
            var len2 = ret[1];
            if (ret[3]) {
                ptr2 = 0; len2 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred3_0 = ptr2;
            deferred3_1 = len2;
            return getStringFromWasm0(ptr2, len2);
        } finally {
            wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * 结构化通道在时刻 t 的最新消息（Raw 面板）。
     * @param {number} channel_id
     * @param {number} time_ns
     * @returns {string}
     */
    raw_message(channel_id, time_ns) {
        let deferred2_0;
        let deferred2_1;
        try {
            const ret = wasm.xvppackage_raw_message(this.__wbg_ptr, channel_id, time_ns);
            var ptr1 = ret[0];
            var len1 = ret[1];
            if (ret[3]) {
                ptr1 = 0; len1 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * 消息原始字节（不做 base64 包裹）。
     * 场景面板高频解析用：省掉 base64 编解码与 JSON 外壳解析（大消息可达数 MB）。
     * @param {number} channel_id
     * @param {number} time_ns
     * @returns {Uint8Array}
     */
    raw_message_bytes(channel_id, time_ns) {
        const ret = wasm.xvppackage_raw_message_bytes(this.__wbg_ptr, channel_id, time_ns);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @param {number} channel_id
     * @param {number} time_ns
     * @returns {string}
     */
    ros_decode_message(channel_id, time_ns) {
        let deferred2_0;
        let deferred2_1;
        try {
            const ret = wasm.xvppackage_ros_decode_message(this.__wbg_ptr, channel_id, time_ns);
            var ptr1 = ret[0];
            var len1 = ret[1];
            if (ret[3]) {
                ptr1 = 0; len1 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * Same vertex layout, followed by the ROS frame id in UTF-8.
     * @param {number} channel_id
     * @param {number} time_ns
     * @returns {Uint8Array}
     */
    ros_pointcloud2_framed(channel_id, time_ns) {
        const ret = wasm.xvppackage_ros_pointcloud2_framed(this.__wbg_ptr, channel_id, time_ns);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * PointCloud2 二进制直通（P5 性能）：跳过 JSON/base64，直接返回
     * 交错顶点缓冲 [x,y,z, r,g,b,a] × N（f32，28 字节/点）。
     * 输出格式与 web 端 decodePointCloud 的 vertexData 完全一致，可直接喂渲染器。
     * 返回：Uint8Array（首 4 字节为点数 u32 LE，随后为顶点数据）。
     * @param {number} channel_id
     * @param {number} time_ns
     * @returns {Uint8Array}
     */
    ros_pointcloud2_vertices(channel_id, time_ns) {
        const ret = wasm.xvppackage_ros_pointcloud2_vertices(this.__wbg_ptr, channel_id, time_ns);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * seek：返回视频帧命中（JSON: {trackId: frameIndex}）。
     * 结构化消息快照经 `block_messages` 按需读取。
     * @param {number} time_ns
     * @returns {string}
     */
    seek_video(time_ns) {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.xvppackage_seek_video(this.__wbg_ptr, time_ns);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * 按块懒加载开关：开启后，读不到的 pack 数据（未声明 / 稀疏缺页）会登记为缺页，
     * 调用方用 take_faults_json 取走、按页取回、重跑查询。稀疏模式打开包时设置。
     * @param {boolean} on
     */
    set_block_lazy(on) {
        wasm.xvppackage_set_block_lazy(this.__wbg_ptr, on);
    }
    /**
     * 设置 pack 缓存预算（字节）。超预算自动淘汰最久未用的 pack。
     * @param {number} bytes
     */
    set_pack_budget(bytes) {
        wasm.xvppackage_set_pack_budget(this.__wbg_ptr, bytes);
    }
    /**
     * 设置稀疏页预算（字节）；下限 SPARSE_BUDGET_MIN。设小了立即回收。
     * @param {number} bytes
     */
    set_sparse_budget(bytes) {
        wasm.xvppackage_set_sparse_budget(this.__wbg_ptr, bytes);
    }
    /**
     * 稀疏页预算诊断：{"used","budget","evictedBytes","evictedPages"}。
     * @returns {string}
     */
    sparse_budget_stats() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.xvppackage_sparse_budget_stats(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * 稀疏 pack 的总长与页大小（未声明返回 0）。
     * @param {string} path
     * @returns {string}
     */
    sparse_pack_info(path) {
        let deferred2_0;
        let deferred2_1;
        try {
            const ptr0 = passStringToWasm0(path, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.xvppackage_sparse_pack_info(this.__wbg_ptr, ptr0, len0);
            deferred2_0 = ret[0];
            deferred2_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * @returns {number}
     */
    start_time_ns() {
        const ret = wasm.xvppackage_start_time_ns(this.__wbg_ptr);
        return ret;
    }
    /**
     * 取走自上次以来登记的全部缺页区间：[["pack 路径", 偏移, 长度], ...]（取走即清空）。
     * 调用方按页取回，然后重跑查询。
     * @returns {string}
     */
    take_faults_json() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.xvppackage_take_faults_json(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * A bounded schema definition for decoding the exact bytes of a query row.
     * The encoding and name precede the schema data, each terminated by NUL.
     * @param {number} channel_id
     * @returns {Uint8Array | undefined}
     */
    target_schema(channel_id) {
        const ret = wasm.xvppackage_target_schema(this.__wbg_ptr, channel_id);
        let v1;
        if (ret[0] !== 0) {
            v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * TF 快照（单个通道）。见 tf_snapshot_multi。
     * @param {number} channel_id
     * @param {number} time_ns
     * @param {string} fixed_frame
     * @param {number} max_blocks
     * @returns {string}
     */
    tf_snapshot(channel_id, time_ns, fixed_frame, max_blocks) {
        let deferred3_0;
        let deferred3_1;
        try {
            const ptr0 = passStringToWasm0(fixed_frame, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.xvppackage_tf_snapshot(this.__wbg_ptr, channel_id, time_ns, ptr0, len0, max_blocks);
            var ptr2 = ret[0];
            var len2 = ret[1];
            if (ret[3]) {
                ptr2 = 0; len2 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred3_0 = ptr2;
            deferred3_1 = len2;
            return getStringFromWasm0(ptr2, len2);
        } finally {
            wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * TF 快照：把多个 TF 通道（如 ROS 的 /tf 与 /tf_static）的变换合并成一张树，
     * 求值全部帧相对 fixed_frame（空串 = 自动根）的列主序 mat4。
     *
     * 每个通道各取「播放头之前最近的有消息的块」（见 latest_tf_block），再往前回扫至多
     * max_blocks-1 个块；按整块算，块内的消息不再按播放头筛。所以 /tf_static 这类只在录制
     * 开头发了一条的通道，在任何播放头位置都能取到；播放头之后才出现的变换取不到。
     * 同一个 child 在多个通道里都出现时，保留 logTime 最新的一条。
     * JSON 通道直接解析；ROS1 / ROS2 的 tf2_msgs/TFMessage 按定义解码。
     *
     * 返回 JSON：{fixed, scanBlocks, messages, warnings, frames:{name:{parent,ageNs,mat4}}}
     * @param {Uint16Array} channel_ids
     * @param {number} time_ns
     * @param {string} fixed_frame
     * @param {number} max_blocks
     * @returns {string}
     */
    tf_snapshot_multi(channel_ids, time_ns, fixed_frame, max_blocks) {
        let deferred4_0;
        let deferred4_1;
        try {
            const ptr0 = passArray16ToWasm0(channel_ids, wasm.__wbindgen_malloc);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(fixed_frame, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            const ret = wasm.xvppackage_tf_snapshot_multi(this.__wbg_ptr, ptr0, len0, time_ns, ptr1, len1, max_blocks);
            var ptr3 = ret[0];
            var len3 = ret[1];
            if (ret[3]) {
                ptr3 = 0; len3 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred4_0 = ptr3;
            deferred4_1 = len3;
            return getStringFromWasm0(ptr3, len3);
        } finally {
            wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
        }
    }
    /**
     * @returns {number}
     */
    track_count() {
        const ret = wasm.xvppackage_track_count(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Index only, one row per track in tracks_json order. Each row contains
     * track ID, messages, block bytes, raw and stored payload bytes, first
     * and last block times (ns). Empty tracks have no time range.
     * @returns {BigUint64Array}
     */
    track_totals() {
        const ret = wasm.xvppackage_track_totals(this.__wbg_ptr);
        var v1 = getArrayU64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * 轨道清单（JSON）。
     * @returns {string}
     */
    tracks_json() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.xvppackage_tracks_json(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * 读取视频轨 extradata（参数集，长度前缀 NAL）。
     * @param {number} track_id
     * @returns {Uint8Array}
     */
    video_extradata(track_id) {
        const ret = wasm.xvppackage_video_extradata(this.__wbg_ptr, track_id);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * 读取一帧视频（长度前缀 NAL 字节），供 WebCodecs VideoDecoder。
     * @param {number} track_id
     * @param {number} frame_index
     * @returns {Uint8Array}
     */
    video_frame(track_id, frame_index) {
        const ret = wasm.xvppackage_video_frame(this.__wbg_ptr, track_id, frame_index);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * 只读一帧自己的字节（长度前缀 NAL），不等整个 GOP 的页到位。
     * 与 `video_frame` 的区别：`video_frame` 要先读出整个 GOP 负载（稀疏模式下 GOP 的页得全部装载），
     * 这里只读这一帧所在的页。高倍速只出关键帧、暂停态 seek 先出关键帧用。缺页同样登记，调用方取回后重调。
     * @param {number} frame_index
     * @returns {Uint8Array}
     */
    video_frame_alone(frame_index) {
        const ret = wasm.xvppackage_video_frame_alone(this.__wbg_ptr, frame_index);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
}
if (Symbol.dispose) XvpPackage.prototype[Symbol.dispose] = XvpPackage.prototype.free;

/**
 * E5：解析 .xvp bundle（ZIP，store）尾部的中央目录。
 * 输入为文件尾部的字节（须包含完整中央目录并以文件尾结尾）；
 * 输出 JSON [{name, offset, len}]，offset/len 为文件内绝对偏移（数据起始/长度）。
 * 中央目录没完整落在输入里时报 `central directory not in tail`——调用方加大尾部窗口再取。
 * @param {Uint8Array} tail_bytes
 * @returns {string}
 */
export function bundle_dir(tail_bytes) {
    let deferred3_0;
    let deferred3_1;
    try {
        const ptr0 = passArray8ToWasm0(tail_bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.bundle_dir(ptr0, len0);
        var ptr2 = ret[0];
        var len2 = ret[1];
        if (ret[3]) {
            ptr2 = 0; len2 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred3_0 = ptr2;
        deferred3_1 = len2;
        return getStringFromWasm0(ptr2, len2);
    } finally {
        wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
    }
}
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg_Error_408e67f47ca7b58b: function(arg0, arg1) {
            const ret = Error(getStringFromWasm0(arg0, arg1));
            return ret;
        },
        __wbg___wbindgen_throw_bb96b2010945f0bc: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            const offset = table.grow(4);
            table.set(0, undefined);
            table.set(offset + 0, undefined);
            table.set(offset + 1, null);
            table.set(offset + 2, true);
            table.set(offset + 3, false);
        },
    };
    return {
        __proto__: null,
        "./xv_wasm_bg.js": import0,
    };
}

const XvpPackageFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_xvppackage_free(ptr, 1));

function _assertClass(instance, klass) {
    if (!(instance instanceof klass)) {
        throw new Error(`expected instance of ${klass.name}`);
    }
}

function getArrayU64FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getBigUint64ArrayMemory0().subarray(ptr / 8, ptr / 8 + len);
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

let cachedBigUint64ArrayMemory0 = null;
function getBigUint64ArrayMemory0() {
    if (cachedBigUint64ArrayMemory0 === null || cachedBigUint64ArrayMemory0.byteLength === 0) {
        cachedBigUint64ArrayMemory0 = new BigUint64Array(wasm.memory.buffer);
    }
    return cachedBigUint64ArrayMemory0;
}

function getStringFromWasm0(ptr, len) {
    return decodeText(ptr >>> 0, len);
}

let cachedUint16ArrayMemory0 = null;
function getUint16ArrayMemory0() {
    if (cachedUint16ArrayMemory0 === null || cachedUint16ArrayMemory0.byteLength === 0) {
        cachedUint16ArrayMemory0 = new Uint16Array(wasm.memory.buffer);
    }
    return cachedUint16ArrayMemory0;
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function passArray16ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 2, 2) >>> 0;
    getUint16ArrayMemory0().set(arg, ptr / 2);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passStringToWasm0(arg, malloc, realloc) {
    if (realloc === undefined) {
        const buf = cachedTextEncoder.encode(arg);
        const ptr = malloc(buf.length, 1) >>> 0;
        getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
        WASM_VECTOR_LEN = buf.length;
        return ptr;
    }

    let len = arg.length;
    let ptr = malloc(len, 1) >>> 0;

    const mem = getUint8ArrayMemory0();

    let offset = 0;

    for (; offset < len; offset++) {
        const code = arg.charCodeAt(offset);
        if (code > 0x7F) break;
        mem[ptr + offset] = code;
    }
    if (offset !== len) {
        if (offset !== 0) {
            arg = arg.slice(offset);
        }
        ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
        const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
        const ret = cachedTextEncoder.encodeInto(arg, view);

        offset += ret.written;
        ptr = realloc(ptr, len, offset, 1) >>> 0;
    }

    WASM_VECTOR_LEN = offset;
    return ptr;
}

function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_externrefs.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(ptr, len) {
    numBytesDecoded += len;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
        cachedTextDecoder.decode();
        numBytesDecoded = len;
    }
    return cachedTextDecoder.decode(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

const cachedTextEncoder = new TextEncoder();

if (!('encodeInto' in cachedTextEncoder)) {
    cachedTextEncoder.encodeInto = function (arg, view) {
        const buf = cachedTextEncoder.encode(arg);
        view.set(buf);
        return {
            read: arg.length,
            written: buf.length
        };
    };
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedBigUint64ArrayMemory0 = null;
    cachedUint16ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (!module.ok) {
            throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
        }

        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;


    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        module_or_path = new URL('xv_wasm_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };
