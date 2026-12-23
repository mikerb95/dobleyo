// Ilustraciones de trazo para las apps de celular, en el estilo del grabado
// del sitio: tinta espresso, rellenos kraft y crema, sombreado con líneas.
// Decorativas (aria-hidden). Los colores salen de los tokens por CSS.

import React, { useId } from "react";
import s from "./pwa.module.css";

/** Borde dentado (sello térmico de la bolsa, filtro de papel). */
function dientes(x0, x1, y, paso, alto) {
  let d = `M${x0} ${y}`;
  for (let x = x0, arriba = true; x < x1; x += paso / 2, arriba = !arriba) {
    d += ` L${Math.min(x + paso / 2, x1)} ${arriba ? y - alto : y}`;
  }
  return d;
}

const idSvg = (id) => id.replace(/[^a-zA-Z0-9_-]/g, "");

function Sombra({ cx = 60, cy = 142, rx = 34 }) {
  return <ellipse className={s.iluShadow} cx={cx} cy={cy} rx={rx} ry="3.6" />;
}

function Bolsa() {
  return (
    <g>
      <path className={s.iluKraftDeep} d={`${dientes(34, 86, 14, 4, 2.6)} L86 27 L34 27 Z`} />
      <path className={s.iluKraft} d="M33 30c0-3 2-4 4-4h46c2 0 4 1 4 4l6 102c0 4-2 6-6 6H33c-4 0-6-2-6-6z" />
      <path className={s.iluHatch} d="M80.5 33l5 96M76.5 33l4.6 96M84.2 36l4.6 92" />
      <path className={s.iluShine} d="M38.5 34l-4 92" />
      <path className={s.iluLine} d="M30 127c15-4 45-4 60 0M86 19h-4" />
      <circle className={s.iluCream} cx="60" cy="42" r="4.6" />
      <circle className={s.iluLine} cx="60" cy="42" r="1.8" />
      <rect className={s.iluCream} x="40" y="57" width="40" height="51" rx="3" />
      <circle className={s.iluFine} cx="60" cy="71" r="7.5" />
      <ellipse className={s.iluFine} cx="60" cy="71" rx="2.6" ry="3.9" transform="rotate(30 60 71)" />
      <path className={s.iluFine} d="M58.6 68.2c1.6 1 1.2 4.4 2.8 5.6" />
      <path className={s.iluLine} d="M48 88h24" />
      <path className={s.iluFine} d="M51 94.5h18M53.5 100.5h13" />
    </g>
  );
}

export function IlustracionBolsa({ className }) {
  return (
    <svg className={`${s.ilu} ${className ?? ""}`} viewBox="0 0 120 150" aria-hidden="true" focusable="false">
      <Sombra />
      <Bolsa />
    </svg>
  );
}

export function IlustracionGotero({ className }) {
  return (
    <svg className={`${s.ilu} ${className ?? ""}`} viewBox="0 0 120 150" aria-hidden="true" focusable="false">
      <Sombra rx={36} />
      {/* Taza */}
      <path className={s.iluCream} d="M30 96h54v28c0 8-6 14-14 14H44c-8 0-14-6-14-14z" />
      <path className={s.iluLine} d="M84 103c11 0 14 3 14 10s-3 11-14 11M84 109c6 0 8 1 8 4s-2 5-8 5" />
      <path className={s.iluHatch} d="M76 100v30M79.5 100v27" />
      <path className={s.iluFine} d="M30 104h54" />
      {/* Gota que cae */}
      <path className={s.iluInkFill} d="M57 88.5s-2.6 3.6-2.6 5.2a2.6 2.6 0 0 0 5.2 0c0-1.6-2.6-5.2-2.6-5.2z" />
      {/* Base del gotero */}
      <path className={s.iluLine} d="M32 87.5h50" />
      <rect className={s.iluKraft} x="38" y="80.5" width="38" height="6.5" rx="1.6" />
      {/* Filtro de papel que asoma */}
      <path className={s.iluPaper} d={`${dientes(27, 87, 41, 5, 3.2)} L87 43 L27 43 Z`} />
      {/* Cono */}
      <path className={s.iluMucilage} d="M21 42h72L74 80.5H40z" />
      <path className={s.iluHatch} d="M80 46l-11.5 32M85.5 46l-13 32M89 47l-12 28" />
      <path className={s.iluFine} d="M37 47c5 9 7.5 19 8 29M51 47c3 9 4 19 3.6 29M65 47c0 9-1 19-3 29" />
      <path className={s.iluThick} d="M19 42h76" />
      <path className={s.iluLine} d="M92 47c12 0 14 5 12 11s-8 8-16 6" />
    </svg>
  );
}

export function IlustracionCostal({ className }) {
  const id = idSvg(useId());
  return (
    <svg className={`${s.ilu} ${className ?? ""}`} viewBox="0 0 120 150" aria-hidden="true" focusable="false">
      <defs>
        <clipPath id={`${id}c`}>
          <path d="M30 52c-6 24-8 56-3 78 1 5 5 8 11 8h44c6 0 10-3 11-8 5-22 3-54-3-78z" />
        </clipPath>
        <pattern id={`${id}p`} width="5" height="5" patternUnits="userSpaceOnUse">
          <path className={s.iluWeave} d="M0 2.5h5M2.5 0v5" />
        </pattern>
      </defs>
      <Sombra rx={38} />
      <path className={s.iluKraft} d="M30 52c-6 24-8 56-3 78 1 5 5 8 11 8h44c6 0 10-3 11-8 5-22 3-54-3-78z" />
      <rect x="20" y="40" width="80" height="100" fill={`url(#${id}p)`} clipPath={`url(#${id}c)`} />
      <path className={s.iluHatch} d="M86 58c4 20 5 46 1 72M82 60c3 20 4 44 1 70" />
      <path className={s.iluStitch} d="M31 63c19-4 39-4 58 0" />
      <path className={s.iluLine} d="M30 52c10-6 20-4 30-6 10 2 20 0 30 6M40 50l2 10M52 48v10M68 48l-1 10M80 50l-2 10" />
      <path className={s.iluKraftDeep} d="M37 44c14-6 32-6 46 0v4c-14-6-32-6-46 0z" />
      <path className={s.iluKraft} d="M45 41c-2-10 4-18 10-10 1-10 10-12 12-2 4-8 12-4 10 12-10-2-22-2-32 0z" />
      {/* Sello en el costal */}
      <g className={s.iluStamp}>
        <circle cx="60" cy="94" r="18" />
        <circle cx="60" cy="94" r="13.5" />
        <path d="M49 100h22" />
        <text x="60" y="97" textAnchor="middle">DY</text>
      </g>
    </svg>
  );
}

export function IlustracionRepisa({ className }) {
  return (
    <svg className={`${s.ilu} ${className ?? ""}`} viewBox="0 0 120 150" aria-hidden="true" focusable="false">
      <g transform="translate(8 40) scale(.55)"><Bolsa /></g>
      <g transform="translate(50 47) scale(.5)"><Bolsa /></g>
      <rect className={s.iluKraftDeep} x="10" y="116" width="100" height="7" rx="1.5" />
      <path className={s.iluLine} d="M22 123v13l9-13M98 123v13l-9-13" />
      <path className={s.iluFine} d="M10 119.5h100" />
    </svg>
  );
}

/** Hoja de ficha técnica (lectura de un PDF o de un texto). */
export function IlustracionFicha({ className }) {
  return (
    <svg className={`${s.ilu} ${className ?? ""}`} viewBox="0 0 120 150" aria-hidden="true" focusable="false">
      <Sombra rx={38} />
      <path className={s.iluPaper} d="M24 12h56l16 16v110H24z" />
      <path className={s.iluLine} d="M80 12v16h16" />
      <path className={s.iluThick} d="M34 30h30" />
      <path className={s.iluFine} d="M34 38h22" />
      <path className={s.iluFine} d="M34 52h52M34 62h52M34 72h52M34 82h52M34 92h52M34 102h52" />
      <path className={s.iluHatch} d="M58 47v60" />
      <path className={s.iluLine} d="M36 57h14M36 67h10M36 77h16M36 87h12M36 97h14" />
      <path className={s.iluFine} d="M62 57h18M62 67h12M62 77h20M62 87h9M62 97h16" />
      <path className={s.iluFine} d="M34 116h36M34 123h28" />
    </svg>
  );
}

/** Factura de proveedor: tirilla con borde dentado, renglones de productos y total. */
export function IlustracionFactura({ className }) {
  return (
    <svg className={`${s.ilu} ${className ?? ""}`} viewBox="0 0 120 150" aria-hidden="true" focusable="false">
      <Sombra rx={36} />
      <path className={s.iluKraft} d="M30 18h58v112H30z" transform="rotate(4 59 74)" />
      <path className={s.iluPaper} d={`M26 12h62v114${"l-3.1 4l-3.1 -4".repeat(10)}z`} />
      <path className={s.iluThick} d="M36 26h26" />
      <path className={s.iluFine} d="M36 33h18M70 26h10M70 33h10" />
      <path className={s.iluFine} d="M34 42h46" />
      <path className={s.iluLine} d="M36 51h22M36 61h16M36 71h24M36 81h14" />
      <path className={s.iluFine} d="M68 51h12M70 61h10M66 71h14M72 81h8" />
      <path className={s.iluHatch} d="M34 90h46" />
      <path className={s.iluThick} d="M36 101h12M64 101h16" />
      <path className={s.iluFine} d="M36 110h30M36 116h22" />
      <circle className={s.iluCream} cx="74" cy="114" r="7" />
      <path className={s.iluLine} d="M70.6 114.2l2.4 2.4 4.4-5" />
    </svg>
  );
}

/** Grano que gira mientras carga. */
export function GranoCargando({ etiqueta = "Cargando" }) {
  return (
    <span className={s.bean} role="status" aria-label={etiqueta}>
      <svg viewBox="0 0 48 48" aria-hidden="true" focusable="false">
        <circle className={s.beanRing} cx="24" cy="24" r="21" />
        <g className={s.beanBody}>
          <ellipse cx="24" cy="24" rx="9.5" ry="13.5" transform="rotate(30 24 24)" />
          <path d="M19.5 15.8c4.6 2.4 1.6 13.6 9 16.4" />
        </g>
      </svg>
    </span>
  );
}

/**
 * Sello de tinta que se estampa en el cierre (eco del sello de costal del
 * sitio): anillo con texto, palabra al centro y tinta gastada.
 */
export function Sello({ centro, anillo = "DOBLEYO · CAFÉ DE ESPECIALIDAD · ", pie, className }) {
  const id = idSvg(useId());
  return (
    <svg className={`${s.stamp} ${className ?? ""}`} viewBox="0 0 200 200" aria-hidden="true" focusable="false">
      <defs>
        <filter id={`${id}f`} x="-5%" y="-5%" width="110%" height="110%">
          <feTurbulence type="fractalNoise" baseFrequency=".05" numOctaves="2" seed="4" result="w" />
          <feDisplacementMap in="SourceGraphic" in2="w" scale="2.6" xChannelSelector="R" yChannelSelector="G" result="b" />
          <feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" seed="9" result="p" />
          <feColorMatrix in="p" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -3 0 0 0 2.2" result="m" />
          <feComposite in="b" in2="m" operator="in" />
        </filter>
        <path id={`${id}a`} d="M100 100 m-72 0 a72 72 0 1 1 144 0 a72 72 0 1 1 -144 0" />
      </defs>
      <g filter={`url(#${id}f)`} fill="currentColor" stroke="currentColor">
        <circle cx="100" cy="100" r="93" fill="none" strokeWidth="4" />
        <circle cx="100" cy="100" r="85" fill="none" strokeWidth="1.2" />
        <circle cx="100" cy="100" r="58" fill="none" strokeWidth="1.2" />
        <text className={s.stampRing} stroke="none">
          <textPath href={`#${id}a`} textLength="446" lengthAdjust="spacing">{anillo}</textPath>
        </text>
        <text className={s.stampCenter} x="100" y="106" textAnchor="middle" stroke="none">{centro}</text>
        {pie && <text className={s.stampFoot} x="100" y="126" textAnchor="middle" stroke="none">{pie}</text>}
        <path d="M66 86h68" strokeWidth="1.2" />
      </g>
    </svg>
  );
}
