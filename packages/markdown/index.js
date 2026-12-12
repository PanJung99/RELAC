import { lexer } from 'marked';

// Keep markup out of the audio while preserving the same words on both clients.
function parse(source, speech) {
  const runs = [];
  function add(text, style = {}) {
    if (text) runs.push({ ...style, text });
  }

  function visit(tokens, style = {}, block = false) {
    let separate = false;
    for (const token of tokens) {
      if (token.type === 'space' || token.type === 'hr' || token.type === 'def') continue;
      if (block && separate) add('\n');
      separate = true;
      switch (token.type) {
        case 'heading':
        case 'strong':
          visit(token.tokens, { ...style, bold: true });
          break;
        case 'em':
          visit(token.tokens, { ...style, italic: true });
          break;
        case 'del':
          visit(token.tokens, { ...style, strike: true });
          break;
        case 'blockquote':
          visit(token.tokens, { ...style, quote: true }, true);
          break;
        case 'code':
        case 'codespan':
          add(token.text, { ...style, code: true });
          break;
        case 'link':
          visit(token.tokens, /^https?:\/\//i.test(token.href) ? { ...style, href: token.href } : style);
          break;
        case 'list':
          token.items.forEach((item, index) => {
            if (index) add('\n');
            if (!speech) add(token.ordered ? `${token.start + index}. ` : '• ');
            visit(item.tokens, style, true);
          });
          break;
        case 'table':
          [token.header, ...token.rows].forEach((row, index) => {
            if (index) add('\n');
            row.forEach((cell, column) => {
              if (column) add(speech ? ', ' : ' · ');
              visit(cell.tokens, index ? style : { ...style, bold: true });
            });
          });
          break;
        case 'br':
          add('\n');
          break;
        default:
          if (token.tokens) visit(token.tokens, style);
          else add(token.text ?? token.raw, style);
      }
    }
  }
  visit(lexer(source), {}, true);
  return runs;
}

export function messageRuns(source) {
  const runs = parse(source, false);
  return runs.length ? runs : [{ text: source }];
}

export function speechText(source) {
  return parse(source, true).map(run => run.text).join('').trim();
}
