// Software WebGL can block the browser's main thread at compositor readback.
// Keep the visible canvas untouched while drawing, then blit the completed
// full-size color attachment. One in-flight frame, no CPU pixel copies.
export function deferredSurface(gl: WebGL2RenderingContext, timing?: (name: string, ms: number) => void, onPresent?: () => void) {
  let width = 0, height = 0;
  let target: WebGLFramebuffer | null = null;
  let color: WebGLRenderbuffer | null = null;
  let depth: WebGLRenderbuffer | null = null;
  let fence: WebGLSync | null = null;
  let raf = 0;
  let started = 0;
  let disabled = false;
  let expiry: ReturnType<typeof setTimeout> | undefined;

  function cancel() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (fence) gl.deleteSync(fence);
    fence = null;
  }

  function destroy() {
    if (!target && !color && !depth && !fence) return;
    clearTimeout(expiry);
    cancel();
    gl.deleteFramebuffer(target);
    gl.deleteRenderbuffer(color);
    gl.deleteRenderbuffer(depth);
    target = color = depth = null;
  }

  function present() {
    cancel();
    if (!target || gl.isContextLost()) return;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    onPresent?.();
    timing?.("sceneReady", performance.now() - started);
    // Keep a paused view in the normal canvas, not in two extra GPU attachments.
    expiry = setTimeout(destroy, 2000);
  }

  function poll() {
    raf = 0;
    if (!fence) return;
    // Timeout zero never waits for the GPU. Bound the delay even if syncs fail.
    const state = gl.clientWaitSync(fence, 0, 0);
    if (state === gl.TIMEOUT_EXPIRED && performance.now() - started < 150) {
      raf = requestAnimationFrame(poll);
    } else {
      if (state === gl.WAIT_FAILED) disabled = true;
      present();
    }
  }

  function begin(w: number, h: number) {
    if (disabled || w * h > 4096 * 2160 || gl.isContextLost()) {
      destroy();
      return false;
    }
    if (target && (width !== w || height !== h)) destroy();
    if (fence) present();
    clearTimeout(expiry);
    if (!target) {
      width = w;
      height = h;
      target = gl.createFramebuffer();
      color = gl.createRenderbuffer();
      depth = gl.createRenderbuffer();
      if (target && color && depth) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, target);
        gl.bindRenderbuffer(gl.RENDERBUFFER, color);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, w, h);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
        gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
        gl.bindRenderbuffer(gl.RENDERBUFFER, null);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) return true;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      }
      destroy();
      disabled = true;
      return false;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    return true;
  }

  function end(complete: boolean) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!complete) {
      destroy();
      return;
    }
    started = performance.now();
    fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!fence) {
      disabled = true;
      present();
      return;
    }
    gl.flush();
    raf = requestAnimationFrame(poll);
  }

  return { begin, end, destroy };
}
