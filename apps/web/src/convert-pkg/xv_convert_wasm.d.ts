/* tslint:disable */
/* eslint-disable */

/**
 * Binary transfer for remote windows. Move each file out once without constructing
 * a base64 string or a second copy of the entire package in JS.
 */
export class ConvertedWindow {
    free(): void;
    [Symbol.dispose](): void;
    constructor(mcap: Uint8Array);
    next_name(): string | undefined;
    take_file(): Uint8Array | undefined;
}

/**
 * Decode the supplied record payload with its declared schema. This reader
 * belongs to the lazy module and can be released at each recording segment.
 */
export class TargetPayloadDecoder {
    free(): void;
    [Symbol.dispose](): void;
    decode(bytes: Uint8Array): string;
    constructor(encoding: string, schema: Uint8Array);
}

/**
 * MCAP 字节 → XVP 虚拟目录（JSON：{files:[{name,base64}], messageCount, blockCount}）。
 */
export function convert_mcap(mcap: Uint8Array): string;

/**
 * Decode a bounded lookback chunk in the conversion worker. Reuse the
 * normal MCAP CRC, decompressed size and compression checks.
 */
export function mcap_chunk_records(payload: Uint8Array): Uint8Array;

/**
 * ROS1 bag 字节 → MCAP 字节（规范化；db3 需 sqlite 仅原生）。
 */
export function normalize_bag(bag: Uint8Array): Uint8Array;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_targetpayloaddecoder_free: (a: number, b: number) => void;
    readonly targetpayloaddecoder_decode: (a: number, b: number, c: number) => [number, number, number, number];
    readonly targetpayloaddecoder_new: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly __wbg_convertedwindow_free: (a: number, b: number) => void;
    readonly convert_mcap: (a: number, b: number) => [number, number, number, number];
    readonly convertedwindow_new: (a: number, b: number) => [number, number, number];
    readonly convertedwindow_next_name: (a: number) => [number, number];
    readonly convertedwindow_take_file: (a: number) => [number, number];
    readonly mcap_chunk_records: (a: number, b: number) => [number, number, number, number];
    readonly normalize_bag: (a: number, b: number) => [number, number, number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
