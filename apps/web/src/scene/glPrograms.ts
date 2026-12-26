/** Queue all links on one scene context before the first blocking status
 * query. LINK_STATUS includes shader compile failures. Read logs only on
 * failure, and hand the caller either the complete set or no programs. */
export function linkScenePrograms(gl: WebGL2RenderingContext, sources: readonly [string, string][]) {
  const programs: WebGLProgram[] = [];
  const attachments: [WebGLProgram, WebGLShader][] = [];
  let complete = false;
  try {
    for (const [vertex, fragment] of sources) {
      const program = gl.createProgram();
      if (!program) throw Error("GL program allocation failed");
      programs.push(program);
      const attach = (type: number, source: string) => {
        const shader = gl.createShader(type);
        if (!shader) throw Error("GL shader allocation failed");
        try {
          gl.shaderSource(shader, source);
          gl.compileShader(shader);
          gl.attachShader(program, shader);
          attachments.push([program,shader]);
        } finally {
          // Attached shaders stay alive until detached after linking.
          gl.deleteShader(shader);
        }
      };
      attach(gl.VERTEX_SHADER, vertex);
      attach(gl.FRAGMENT_SHADER, fragment);
      gl.linkProgram(program);
    }
    for (const program of programs) {
      if (gl.getProgramParameter(program, gl.LINK_STATUS)) continue;
      const details = attachments.filter(([p]) => p === program)
        .map(([,shader]) => gl.getShaderInfoLog(shader));
      throw Error(["GL link failed",gl.getProgramInfoLog(program),...details].filter(Boolean).join("\n"));
    }
    complete = true;
    return programs;
  } finally {
    for (const [program, shader] of attachments) gl.detachShader(program, shader);
    if (!complete) for (const program of programs) gl.deleteProgram(program);
  }
}
