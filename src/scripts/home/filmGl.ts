/**
 * Pantalla WebGL2 del hero: pinta el video con su propio revelado.
 *
 * - Encuadre igual a `object-fit: cover`, con acercamiento lento y corrimiento
 *   por el cursor (misma cuenta que `coverPoint`, así las anotaciones caen
 *   donde deben).
 * - Revelado cálido: sombras hacia el espresso de la marca, altas luces hacia
 *   crema, saturación contenida y una sombra en el lado del texto que nace de
 *   la imagen (no un velo plano encima).
 * - Grano de película animado y viñeta.
 * - Cambio de toma: el último cuadro de la toma anterior queda congelado en
 *   una segunda textura y se deshace en granos (celdas de Worley), con un
 *   borde encendido color caramelo, desde el punto que la toma nueva señala.
 *
 * Si WebGL2 no está o el shader no compila, `createFilmGl` devuelve null y el
 * hero se queda con el <video> normal debajo.
 */

const VERT = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;
uniform sampler2D uCur;
uniform sampler2D uPrev;
uniform vec2 uRes;      // lienzo en px reales
uniform vec2 uBox;      // caja en px CSS
uniform vec2 uVid;      // tamaño del video
uniform float uZoom;
uniform vec2 uShift;    // fracción de la caja
uniform float uMix;     // 0 = toma anterior, 1 = toma nueva
uniform vec2 uOrigin;   // origen del deshacer, px CSS
uniform float uTime;
uniform float uScroll;  // 0 arriba, 1 el hero ya salió
uniform vec2 uMouse;    // px CSS; negativo = sin cursor
uniform float uMobile;
uniform float uHasPrev;
out vec4 outColor;

const vec3 ESPRESSO = vec3(0.169, 0.114, 0.082);
const vec3 CREAM = vec3(0.965, 0.945, 0.918);
const vec3 CARAMEL = vec3(0.706, 0.392, 0.184);

uvec2 pcg2d(uvec2 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v = v ^ (v >> 16u);
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v = v ^ (v >> 16u);
  return v;
}
vec2 hash2(vec2 p) {
  uvec2 h = pcg2d(uvec2(ivec2(floor(p)) + 32768));
  return vec2(h) / 4294967295.0;
}

// Worley: vector al centro del grano más cercano (xy) y su valor aleatorio (z).
vec3 worley(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  float best = 9.0; vec3 res = vec3(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(x, y);
    vec2 d = g + hash2(i + g) * 0.7 + 0.15 - f;
    float dd = dot(d, d);
    if (dd < best) { best = dd; res = vec3(d, hash2(i + g + 17.0).x); }
  }
  return res;
}

// Grano de café en coordenadas de su celda: elipse girada al azar con el
// surco al centro. x: 1 dentro del grano; y: 1 sobre el surco; z: 1 en el borde.
vec3 coffeeBean(vec3 w) {
  float a = w.z * 6.2832;
  mat2 r = mat2(cos(a), -sin(a), sin(a), cos(a));
  vec2 l = r * w.xy;
  float e = length(l / vec2(0.42, 0.29));
  float inside = smoothstep(1.0, 0.9, e);
  float crease = smoothstep(0.05, 0.015, abs(l.y + 0.05 * sin(l.x * 9.0))) * smoothstep(0.85, 0.5, e);
  float rim = smoothstep(0.78, 0.92, e) * inside;
  return vec3(inside, crease, rim);
}

vec2 coverUv(vec2 p, float zoom) {
  float s = max(uBox.x / uVid.x, uBox.y / uVid.y) * zoom;
  vec2 size = uVid * s;
  return (p - (uBox - size) * 0.5 - uShift * uBox) / size;
}

vec3 grade(vec3 c, vec2 q) {
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  c = mix(vec3(l), c, 0.86);                         // saturación contenida
  c = mix(c, c * vec3(1.06, 0.98, 0.9), 0.7);        // temperatura cálida
  c = mix(ESPRESSO, c, 0.86 + 0.14 * l);             // sombras hacia espresso
  c = mix(c, CREAM, smoothstep(0.72, 1.0, l) * 0.18);// altas luces hacia crema
  c = (c - 0.5) * 1.08 + 0.5;                        // un poco de contraste
  return clamp(c, 0.0, 1.0);
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) / uRes * uBox; // px CSS, origen arriba
  vec2 q = p / uBox;

  vec3 cur = texture(uCur, clamp(coverUv(p, uZoom), 0.0, 1.0)).rgb;
  vec3 col = cur;
  float edge = 0.0;

  if (uHasPrev > 0.5 && uMix < 1.0) {
    // La toma anterior sigue empujando hacia adelante mientras se deshace
    vec3 prev = texture(uPrev, clamp(coverUv(p, uZoom * (1.0 + 0.05 * uMix)), 0.0, 1.0)).rgb;
    // La toma vieja se parte en granos: primero se abren los huecos entre
    // ellos (ahí ya se ve la toma nueva), después cada grano se tuesta, se
    // enciende en el borde y se va. El orden lo da su distancia al punto que
    // señala la toma nueva, con algo de azar por grano.
    float grain = max(16.0, uBox.y / 26.0);
    vec3 w = worley(p / grain);
    vec3 b = coffeeBean(w);
    float far = length((p - uOrigin) / length(uBox));
    float thrBean = w.z * 0.36 + far * 0.7;
    float thr = mix(thrBean - 0.22, thrBean, b.x);
    float t = uMix * 1.32;
    float reveal = smoothstep(thr, thr + 0.015, t);
    float heat = smoothstep(thrBean - 0.18, thrBean, t) * b.x;
    // El grano se tuesta (y se le marca el surco) justo antes de irse
    prev = mix(prev, ESPRESSO * 0.7, heat * 0.75);
    prev *= 1.0 - b.y * smoothstep(thrBean - 0.22, thrBean - 0.1, t) * 0.6;
    edge = b.z * heat * (1.0 - reveal);
    col = mix(prev, cur, reveal);
  }

  col = grade(col, q);

  // Sombra del lado del texto: un charco oscuro y suave, no una franja.
  // En móvil el texto va abajo y ocupa casi la mitad: la sombra sube desde
  // la base, y arriba queda una más leve para el rótulo de la toma.
  if (uMobile > 0.5) {
    float low = smoothstep(0.3, 0.78, q.y);
    float lum = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(col, ESPRESSO * 0.7, low * (0.74 + 0.2 * lum));
    col = mix(col, ESPRESSO * 0.75, smoothstep(0.24, 0.0, q.y) * 0.5);
  } else {
    float pool = 1.0 - smoothstep(0.0, 1.0, length((q - vec2(0.18, 0.58)) / vec2(0.62, 0.95)));
    // Más sombra donde la imagen es clara (grano verde, filtrado)
    float lum = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(col, ESPRESSO * 0.75, pool * (0.62 + 0.3 * lum));
    // Base: une el hero con la barra de capítulos
    col = mix(col, ESPRESSO * 0.7, smoothstep(0.72, 1.0, q.y) * 0.65);
  }

  // Luz cálida que sigue al cursor
  if (uMouse.x >= 0.0) {
    float m = 1.0 - smoothstep(0.0, uBox.y * 0.55, length(p - uMouse));
    col += CARAMEL * m * m * 0.10;
  }

  // Borde encendido de los granos que se están yendo
  col = mix(col, CARAMEL * 1.3, edge * 0.9);

  // Viñeta
  vec2 v = q - 0.5;
  col *= 1.0 - dot(v, v) * 0.4;

  // Al salir con el scroll: más oscuro y apagado
  col = mix(col, ESPRESSO * 0.8, uScroll * 0.55);

  // Grano de película (cambia 24 veces por segundo, como la película)
  float n = hash2(p / 1.6 + floor(uTime * 24.0) * 31.7).x - 0.5;
  col += n * 0.055;

  outColor = vec4(col, 1.0);
}`;

export interface FilmUniforms {
  zoom: number;
  shiftX: number;
  shiftY: number;
  mix: number;
  originX: number;
  originY: number;
  time: number;
  scroll: number;
  mouseX: number;
  mouseY: number;
  mobile: boolean;
}

export interface FilmGl {
  /** Sube el cuadro actual del video (solo cuando hay uno nuevo). */
  upload(video: HTMLVideoElement): void;
  /** Congela lo que hay en pantalla como toma anterior (justo antes de un corte). */
  freeze(): void;
  /** Ajusta el lienzo a su caja; devuelve el tamaño en px CSS. */
  resize(): { w: number; h: number };
  draw(u: FilmUniforms, vidW: number, vidH: number): void;
  /** Baja la resolución si los fotogramas tardan (media de 40). */
  sample(frameMs: number): void;
  destroy(): void;
}

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    console.error('[hero film]', gl.getShaderInfoLog(sh));
    return null;
  }
  return sh;
}

function makeTexture(gl: WebGL2RenderingContext): WebGLTexture | null {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  // 1 px espresso mientras llega el primer cuadro
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([43, 29, 21, 255]));
  return tex;
}

export function createFilmGl(canvas: HTMLCanvasElement): FilmGl | null {
  let gl: WebGL2RenderingContext | null = null;
  try {
    gl = canvas.getContext('webgl2', { alpha: false, antialias: false, premultipliedAlpha: false, powerPreference: 'high-performance' });
  } catch (_) {
    return null;
  }
  if (!gl) return null;

  const vs = compile(gl, gl.VERTEX_SHADER, VERT);
  const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return null;
  const prog = gl.createProgram();
  if (!prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    console.error('[hero film]', gl.getProgramInfoLog(prog));
    return null;
  }
  gl.useProgram(prog);

  // Un solo triángulo que cubre el lienzo (sin costura de dos triángulos)
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  const U = (name: string) => gl!.getUniformLocation(prog, name);
  const u = {
    cur: U('uCur'), prev: U('uPrev'), res: U('uRes'), box: U('uBox'), vid: U('uVid'), zoom: U('uZoom'),
    shift: U('uShift'), mix: U('uMix'), origin: U('uOrigin'), time: U('uTime'), scroll: U('uScroll'),
    mouse: U('uMouse'), mobile: U('uMobile'), hasPrev: U('uHasPrev'),
  };

  // Dos texturas que se turnan: la del video en vivo y la toma congelada.
  const texA = makeTexture(gl);
  const texB = makeTexture(gl);
  let live = texA;
  let frozen = texB;
  let hasPrev = false;
  let hasFrame = false;
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);

  let dpr = Math.min(window.devicePixelRatio || 1, 2);
  let boxW = 1;
  let boxH = 1;
  const times: number[] = [];
  let pendingResize = false;

  return {
    upload(video) {
      if (video.readyState < 2) return;
      gl!.activeTexture(gl!.TEXTURE0);
      gl!.bindTexture(gl!.TEXTURE_2D, live);
      gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, gl!.RGBA, gl!.UNSIGNED_BYTE, video);
      hasFrame = true;
    },
    freeze() {
      if (!hasFrame) return;
      // La textura en vivo pasa a ser la anterior; el próximo cuadro va a la otra.
      [live, frozen] = [frozen, live];
      hasPrev = true;
    },
    resize() {
      const r = canvas.getBoundingClientRect();
      boxW = Math.max(1, r.width);
      boxH = Math.max(1, r.height);
      const w = Math.round(boxW * dpr);
      const h = Math.round(boxH * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      return { w: boxW, h: boxH };
    },
    draw(v, vidW, vidH) {
      const g = gl!;
      if (pendingResize) {
        pendingResize = false;
        this.resize();
      }
      g.viewport(0, 0, canvas.width, canvas.height);
      g.activeTexture(g.TEXTURE0);
      g.bindTexture(g.TEXTURE_2D, live);
      g.uniform1i(u.cur, 0);
      g.activeTexture(g.TEXTURE1);
      g.bindTexture(g.TEXTURE_2D, frozen);
      g.uniform1i(u.prev, 1);
      g.uniform2f(u.res, canvas.width, canvas.height);
      g.uniform2f(u.box, boxW, boxH);
      g.uniform2f(u.vid, vidW || 16, vidH || 9);
      g.uniform1f(u.zoom, v.zoom);
      g.uniform2f(u.shift, v.shiftX, v.shiftY);
      g.uniform1f(u.mix, v.mix);
      g.uniform2f(u.origin, v.originX, v.originY);
      g.uniform1f(u.time, v.time);
      g.uniform1f(u.scroll, v.scroll);
      g.uniform2f(u.mouse, v.mouseX, v.mouseY);
      g.uniform1f(u.mobile, v.mobile ? 1 : 0);
      g.uniform1f(u.hasPrev, hasPrev ? 1 : 0);
      g.drawArrays(g.TRIANGLES, 0, 3);
    },
    sample(ms) {
      times.push(ms);
      if (times.length < 40) return;
      const avg = times.reduce((a, b) => a + b, 0) / times.length;
      times.length = 0;
      if (avg > 24 && dpr > 0.75) {
        dpr = Math.max(0.75, dpr - 0.25);
        // Cambiar el tamaño del lienzo lo borra: se aplica al empezar el
        // próximo draw, no ahora (si no, se ve un cuadro negro).
        pendingResize = true;
      }
    },
    destroy() {
      gl!.deleteTexture(texA);
      gl!.deleteTexture(texB);
      gl!.deleteBuffer(buf);
      gl!.deleteProgram(prog);
      gl!.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}
