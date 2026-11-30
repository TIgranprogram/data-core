export function collectNotes(pane) {
  const rows = [...pane.querySelectorAll('.bubbleContent')].map(b => ({
    titles: [...b.querySelectorAll('.attaches button .title')].map(e => e.textContent.trim()),
    text: [...b.children].filter(e => e.classList.contains('text')).map(e => e.innerText.trim()).join('\n').slice(0, 4000),
    quote: b.querySelector('.link .detail')?.textContent.trim() || '',
    quotedText: b.querySelector('.link .mark .text:last-child')?.textContent.trim() || '',
    quotes: !!b.querySelector('.link')
  }));
  const notes = [];
  function add(name, kind, text) { if (text) notes.push({ name, kind, text }); }
  for (const [i, row] of rows.entries()) {
    if (row.quote && row.text) add(row.quote, 'reply', row.text);
    for (const title of row.titles) {
      add(title, 'caption', row.text);
      for (const n of [rows[i-1], rows[i+1]]) {
        if (n && !n.titles.length && !n.quotes && n.text) {
          add(title, 'nearby', n.text);
          for (const reply of rows) {
            if (reply.quotes && !reply.quote && reply.quotedText === n.text && reply.text) {
              add(title, 'nearby', 'Ответ на «' + n.text + '»: ' + reply.text);
            }
          }
        }
      }
    }
  }
  return notes;
}
