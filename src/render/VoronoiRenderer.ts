import { RENDER_SIZE } from '../types';

/**
 * WebGL2 renderer for the particle swarm.
 *
 * Every seed is splatted into an integer ID texture. A Jump Flooding Algorithm
 * (JFA) then finds, for every screen pixel, the nearest seed — producing the
 * exact Voronoi coloring of obamify's compute shaders. A final pass paints the
 * pixel with the seed's source color. 1024×1024, 10 JFA passes, no dependencies.
 */
const R = RENDER_SIZE;
const TEX_W = 1024; // Power of two; seed id → texel is (id & 1023, id >> 10)
const EMPTY_ID = 0xffffffff;
// clearBuffer*v always reads four components for a color buffer, even for R32UI.
const EMPTY_CLEAR = new Uint32Array([EMPTY_ID, EMPTY_ID, EMPTY_ID, EMPTY_ID]);

const FULLSCREEN_VS = `#version 300 es
precision highp float;
void main() {
  vec2 v = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(v * 2.0 - 1.0, 0.0, 1.0);
}`;

const SPLAT_VS = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D uSeedPos;
uniform float uRenderSize;
flat out uint vId;
void main() {
  int id = gl_VertexID;
  ivec2 tc = ivec2(id & 1023, id >> 10);
  vec2 p = texelFetch(uSeedPos, tc, 0).rg;
  vec2 ndc = (p / uRenderSize) * 2.0 - 1.0;
  gl_Position = vec4(ndc, 0.0, 1.0);
  gl_PointSize = 1.0;
  vId = uint(id);
}`;

const SPLAT_FS = `#version 300 es
precision highp float;
precision highp int;
flat in uint vId;
layout(location = 0) out uint outId;
void main() {
  outId = vId;
}`;

const JFA_FS = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D uSeedPos;
uniform highp usampler2D uSrcIds;
uniform int uStep;
layout(location = 0) out uint outId;

float dist2(vec2 a, vec2 b) {
  vec2 d = a - b;
  return dot(d, d);
}

void main() {
  ivec2 gid = ivec2(gl_FragCoord.xy);
  vec2 p = gl_FragCoord.xy;

  uint best = texelFetch(uSrcIds, gid, 0).r;
  float bestD = 1.0e30;
  if (best != 0xffffffffu) {
    vec2 sp = texelFetch(uSeedPos, ivec2(int(best) & 1023, int(best) >> 10), 0).rg;
    bestD = dist2(p, sp);
  }

  for (int oy = -1; oy <= 1; oy++) {
    for (int ox = -1; ox <= 1; ox++) {
      if (ox == 0 && oy == 0) continue;
      ivec2 q = gid + ivec2(ox * uStep, oy * uStep);
      if (q.x < 0 || q.y < 0 || q.x >= ${R} || q.y >= ${R}) continue;
      uint cand = texelFetch(uSrcIds, q, 0).r;
      if (cand == 0xffffffffu) continue;
      vec2 cp = texelFetch(uSeedPos, ivec2(int(cand) & 1023, int(cand) >> 10), 0).rg;
      float d = dist2(p, cp);
      if (d < bestD) {
        bestD = d;
        best = cand;
      }
    }
  }
  outId = best;
}`;

const SHADE_FS = `#version 300 es
precision highp float;
precision highp int;
uniform highp usampler2D uIds;
uniform highp sampler2D uColors;
out vec4 outColor;
void main() {
  ivec2 gid = ivec2(gl_FragCoord.xy);
  uint id = texelFetch(uIds, gid, 0).r;
  if (id == 0xffffffffu) {
    outColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }
  vec4 c = texelFetch(uColors, ivec2(int(id) & 1023, int(id) >> 10), 0);
  outColor = vec4(c.rgb, 1.0);
}`;

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Не удалось создать шейдер WebGL');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'unknown shader error';
    gl.deleteShader(shader);
    throw new Error(`Ошибка шейдера: ${log}`);
  }
  return shader;
}

function createProgram(gl: WebGL2RenderingContext, vsSource: string, fsSource: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
  const program = gl.createProgram();
  if (!program) throw new Error('Не удалось создать WebGL-программу');
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? 'unknown link error';
    gl.deleteProgram(program);
    throw new Error(`Ошибка линковки шейдера: ${log}`);
  }
  return program;
}

function makeDataTexture(
  gl: WebGL2RenderingContext,
  internalFormat: number,
  width: number,
  height: number,
  format: number,
  type: number,
): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) throw new Error('Не удалось создать WebGL-текстуру');
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, format, type, null);
  return tex;
}

export class VoronoiRenderer {
  readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly vao: WebGLVertexArrayObject;
  private readonly splatProgram: WebGLProgram;
  private readonly jfaProgram: WebGLProgram;
  private readonly shadeProgram: WebGLProgram;

  private readonly uSplatSeedPos: WebGLUniformLocation | null;
  private readonly uSplatRenderSize: WebGLUniformLocation | null;
  private readonly uJfaSeedPos: WebGLUniformLocation | null;
  private readonly uJfaSrcIds: WebGLUniformLocation | null;
  private readonly uJfaStep: WebGLUniformLocation | null;
  private readonly uShadeIds: WebGLUniformLocation | null;
  private readonly uShadeColors: WebGLUniformLocation | null;

  private readonly seedPosTex: WebGLTexture;
  private readonly colorsTex: WebGLTexture;
  private readonly idsTex: [WebGLTexture, WebGLTexture];
  private readonly fbos: [WebGLFramebuffer, WebGLFramebuffer];

  private seedCount = 0;
  private seedRows = 1;
  private seedPosData = new Float32Array(TEX_W * 2);
  private colorData = new Uint8Array(TEX_W * 4);
  private readonly steps: number[] = [];
  private contextLost = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      throw new Error('WebGL2 недоступен в этом браузере');
    }
    this.gl = gl;

    canvas.width = R;
    canvas.height = R;

    canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      this.contextLost = true;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.contextLost = false;
    });

    this.splatProgram = createProgram(gl, SPLAT_VS, SPLAT_FS);
    this.jfaProgram = createProgram(gl, FULLSCREEN_VS, JFA_FS);
    this.shadeProgram = createProgram(gl, FULLSCREEN_VS, SHADE_FS);

    this.uSplatSeedPos = gl.getUniformLocation(this.splatProgram, 'uSeedPos');
    this.uSplatRenderSize = gl.getUniformLocation(this.splatProgram, 'uRenderSize');
    this.uJfaSeedPos = gl.getUniformLocation(this.jfaProgram, 'uSeedPos');
    this.uJfaSrcIds = gl.getUniformLocation(this.jfaProgram, 'uSrcIds');
    this.uJfaStep = gl.getUniformLocation(this.jfaProgram, 'uStep');
    this.uShadeIds = gl.getUniformLocation(this.shadeProgram, 'uIds');
    this.uShadeColors = gl.getUniformLocation(this.shadeProgram, 'uColors');

    const vao = gl.createVertexArray();
    if (!vao) throw new Error('Не удалось создать VAO');
    this.vao = vao;

    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.SCISSOR_TEST);

    this.seedPosTex = makeDataTexture(gl, gl.RG32F, TEX_W, 1, gl.RG, gl.FLOAT);
    this.colorsTex = makeDataTexture(gl, gl.RGBA8, TEX_W, 1, gl.RGBA, gl.UNSIGNED_BYTE);

    const idTexA = makeDataTexture(gl, gl.R32UI, R, R, gl.RED_INTEGER, gl.UNSIGNED_INT);
    const idTexB = makeDataTexture(gl, gl.R32UI, R, R, gl.RED_INTEGER, gl.UNSIGNED_INT);
    this.idsTex = [idTexA, idTexB];

    const fboA = this.makeFramebuffer(idTexA);
    const fboB = this.makeFramebuffer(idTexB);
    this.fbos = [fboA, fboB];
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    // Jump flooding steps: 512, 256, …, 1.
    for (let step = R >> 1; step >= 1; step >>= 1) this.steps.push(step);
  }

  private makeFramebuffer(texture: WebGLTexture): WebGLFramebuffer {
    const gl = this.gl;
    const fbo = gl.createFramebuffer();
    if (!fbo) throw new Error('Не удалось создать framebuffer');
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`Framebuffer не готов (0x${status.toString(16)})`);
    }
    return fbo;
  }

  /** Allocate/copy seed colors. `colors` is RGB, 3 bytes per seed, side² seeds. */
  setData(side: number, colors: Uint8Array): void {
    const gl = this.gl;
    const n = side * side;
    this.seedCount = n;
    this.seedRows = Math.max(1, Math.ceil(n / TEX_W));
    this.seedPosData = new Float32Array(TEX_W * this.seedRows * 2);
    this.colorData = new Uint8Array(TEX_W * this.seedRows * 4);

    for (let i = 0; i < n; i++) {
      this.colorData[i * 4] = colors[i * 3];
      this.colorData[i * 4 + 1] = colors[i * 3 + 1];
      this.colorData[i * 4 + 2] = colors[i * 3 + 2];
      this.colorData[i * 4 + 3] = 255;
    }

    gl.bindTexture(gl.TEXTURE_2D, this.seedPosTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RG32F,
      TEX_W,
      this.seedRows,
      0,
      gl.RG,
      gl.FLOAT,
      this.seedPosData,
    );

    gl.bindTexture(gl.TEXTURE_2D, this.colorsTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA8,
      TEX_W,
      this.seedRows,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      this.colorData,
    );

  }

  /**
   * Upload particle positions. Input is y-down in [0, 1024]; WebGL's framebuffer
   * origin is bottom-left, so Y is flipped once here and everything else can
   * stay in natural window coordinates.
   */
  updateSeeds(posX: Float32Array, posY: Float32Array): void {
    const gl = this.gl;
    const n = this.seedCount;
    const data = this.seedPosData;
    for (let i = 0; i < n; i++) {
      data[i * 2] = posX[i];
      data[i * 2 + 1] = R - posY[i];
    }
    gl.bindTexture(gl.TEXTURE_2D, this.seedPosTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      TEX_W,
      this.seedRows,
      gl.RG,
      gl.FLOAT,
      data,
    );
  }

  render(): void {
    if (this.contextLost || this.seedCount === 0) return;
    const gl = this.gl;

    // 1) Clear ID buffer to the empty sentinel and splat all seeds as points.
    gl.bindVertexArray(this.vao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[0]);
    gl.viewport(0, 0, R, R);
    gl.clearBufferuiv(gl.COLOR, 0, EMPTY_CLEAR);

    gl.useProgram(this.splatProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.seedPosTex);
    gl.uniform1i(this.uSplatSeedPos, 0);
    gl.uniform1f(this.uSplatRenderSize, R);
    gl.drawArrays(gl.POINTS, 0, this.seedCount);

    // 2) Jump flooding passes, ping-ponging between the two ID textures.
    gl.useProgram(this.jfaProgram);
    gl.uniform1i(this.uJfaSeedPos, 0);
    gl.uniform1i(this.uJfaSrcIds, 1);

    let src = 0;
    let dst = 1;
    for (const step of this.steps) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[dst]);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.seedPosTex);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.idsTex[src]);
      gl.uniform1i(this.uJfaStep, step);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      const next = src;
      src = dst;
      dst = next;
    }

    // 3) Look up each pixel's nearest seed color and paint to the canvas.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, R, R);
    gl.useProgram(this.shadeProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.idsTex[src]);
    gl.uniform1i(this.uShadeIds, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.colorsTex);
    gl.uniform1i(this.uShadeColors, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindVertexArray(null);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteTexture(this.seedPosTex);
    gl.deleteTexture(this.colorsTex);
    gl.deleteTexture(this.idsTex[0]);
    gl.deleteTexture(this.idsTex[1]);
    gl.deleteFramebuffer(this.fbos[0]);
    gl.deleteFramebuffer(this.fbos[1]);
    gl.deleteProgram(this.splatProgram);
    gl.deleteProgram(this.jfaProgram);
    gl.deleteProgram(this.shadeProgram);
    gl.deleteVertexArray(this.vao);
  }
}
