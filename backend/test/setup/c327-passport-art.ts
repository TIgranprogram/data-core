import sharp from 'sharp';

function drawing(body: string, [left, top, width, height]: [number, number, number, number] = [0, 0, 510, 650]) {
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${left} ${top} ${width} ${height}">
  <rect x="${left}" y="${top}" width="${width}" height="${height}" fill="white"/>
  <g stroke="#293e52" fill="none" stroke-width="4">${body}</g>
  </svg>`);
  return sharp(svg).png().toBuffer();
}

// Векторная надпись «А–А (1:10)» остаётся одинаковой на хостах с разными шрифтами.
function sectionTitle(offset = 0) {
  return `<g stroke-width="2" stroke-linecap="round" stroke-linejoin="round" transform="translate(-23 ${offset})">
    <path d="M232 530l5-12 5 12m-8-4h6 M248 525h8 M262 530l5-12 5 12m-8-4h6"/>
    <path d="M281 516q-5 8 0 16 M287 521l4-3v12 M296 521h0.1 M296 527h0.1
      M302 521l4-3v12 M313 521a4 4 0 0 1 8 0v6a4 4 0 0 1-8 0z M326 516q5 8 0 16"/>
  </g>`;
}

/** Учебные рисунки: общий вид, общий габарит и две различимые схемы сечения без чисел. */
export async function makeC327PassportArt(): Promise<{ overview: Buffer; overall: Buffer; first: Buffer; second: Buffer }> {
  const [overview, overall, first, second] = await Promise.all([
    drawing('<path d="M130 160l30 278h190l30-278z M160 438l-10 42m200-42 10 42"/><ellipse cx="255" cy="160" rx="125" ry="36"/>'),
    drawing('<rect x="150" y="150" width="210" height="300"/><path d="M150 495h210m-210-20v40m210-40v40 M402 150v300m-20-300h40m-40 300h40"/>'),
    drawing(`
      <circle cx="255" cy="312" r="115"/><circle cx="255" cy="312" r="80"/>
      <path d="M140 477h230m-230-23v46m230-46v46 M416 197v230m-23-230h46m-46 230h46"/>
      <g stroke-width="2">
        <path d="M247 466v-4h4l3-12h6v12h4v4 M251 462h9 M433 301v11h10v-11m-5 0v11"/>
        <path d="M155 471l-14 6 14 6 M355 471l14 6-14 6 M410 211l6-13 6 13 M410 413l6 13 6-13"/>
      </g>
      ${sectionTitle()}`, [125, 185, 332, 357]),
    drawing(`
      <rect x="135" y="212" width="240" height="200"/>
      <path d="M162 239h186v146H162z M135 488h240m-240-24v48m240-48v48 M425 212v200m-24-200h48m-48 200h48"/>
      <g stroke-width="2">
        <path d="M247 477v-4h4l3-12h6v12h4v4 M251 473h9 M442 301v11h10v-11m-5 0v11"/>
        <path d="M150 482l-14 6 14 6 M360 482l14 6-14 6 M419 226l6-13 6 13 M419 398l6 13 6-13"/>
      </g>
      ${sectionTitle(11)}`, [122, 200, 343, 353]),
  ]);
  return { overview, overall, first, second };
}
