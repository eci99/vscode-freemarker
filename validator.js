const { findBuiltin, suggestBuiltin } = require('./builtins');

const { BRANCH_PARENTS, findDirective } = require('./directives');
const {
  INTERPOLATION_SCAN, TAG_SCAN, maskComments, normalizeTemplate, maskRawStrings, nextOffsets, repeatedScan, stringInterpolations
} = require('./syntax');

// Directives that take no parameters, and those that cannot do without them.
const NO_PARAMETERS = new Set([
  'else', 'attempt', 'recover', 'break', 'continue', 'default', 'flush', 'lt', 'rt', 'nt', 't',
  'noparse', 'noautoesc', 'autoesc', 'compress', 'fallback', 'sep'
]);
const REQUIRED_PARAMETERS = new Set([
  'if', 'elseif', 'switch', 'case', 'on', 'list', 'items', 'import', 'include', 'assign', 'local', 'global',
  'setting', 'macro', 'function', 'escape', 'foreach', 'transform', 'outputformat'
]);

// The > that ends a tag; one inside of parentheses, as in (a > b), is an operator.
function findTagEnd(text, start) {
  let quote = null;
  let parentheses = 0;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (quote) {
      if (character === '\\') index += 1;
      else if (character === quote) quote = null;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '(') {
      parentheses += 1;
    } else if (character === ')') {
      parentheses = Math.max(0, parentheses - 1);
    } else if (character === '>' && parentheses === 0) {
      return index;
    }
  }
  return -1;
}

function findInterpolationEnd(text, start) {
  let quote = null;
  let nesting = 0;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (quote) {
      if (character === '\\') index += 1;
      else if (character === quote) quote = null;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '{') {
      nesting += 1;
    } else if (character === '}') {
      if (nesting === 0) return index;
      nesting -= 1;
    }
  }
  return -1;
}

function validateBuiltins(source, blocks) {
  const diagnostics = [];
  const unparsed = blocks.filter((block) => block.name === 'noparse');
  const expressionPattern = /[$#]\{|<[#@][A-Za-z_]/g;
  const tagEnd = repeatedScan(source, findTagEnd, TAG_SCAN);
  const interpolationEnd = repeatedScan(source, findInterpolationEnd, INTERPOLATION_SCAN);
  let match;

  const check = (start, end) => {
    let quote = null;
    for (let index = start; index < end; index += 1) {
      const character = source[index];
      if (quote) {
        if (character === '\\') index += 1;
        else if (character === quote) quote = null;
      } else if (character === '"' || character === "'") {
        quote = character;
      } else if (character === '?' && source[index - 1] !== '?') {
        const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(index + 1, end));
        if (!name || findBuiltin(name[0])) continue;
        const suggestion = suggestBuiltin(name[0]);
        diagnostics.push({
          message: `Unknown built-in ?${name[0]}.${suggestion ? ` Did you mean ?${suggestion}?` : ''}`,
          offset: index + 1,
          length: name[0].length
        });
      }
    }
  };

  while ((match = expressionPattern.exec(source)) !== null) {
    const start = match.index + 2;
    if (unparsed.some((block) => start > block.open.offset + block.open.length && start < block.close.offset)) continue;
    const end = match[0][0] === '<' ? tagEnd(start) : interpolationEnd(start);
    if (end < 0) continue;
    for (const range of [{ start, end }, ...stringInterpolations(source, start, end)]) check(range.start, range.end);
    expressionPattern.lastIndex = end + 1;
  }
  return diagnostics;
}

// Hash literals ({"key": value, ...}) and the brackets around them in the expressions of tags
// and interpolations.
function validateHashes(source, blocks) {
  const diagnostics = [];
  const unparsed = blocks.filter((block) => block.name === 'noparse');
  const expressionPattern = /[$#]\{|<[#@][A-Za-z_]/g;
  const closers = { '{': '}', '[': ']', '(': ')' };
  const tagEnd = repeatedScan(source, findTagEnd, TAG_SCAN);
  const interpolationEnd = repeatedScan(source, findInterpolationEnd, INTERPOLATION_SCAN);
  let match;

  const check = (start, end) => {
    const report = (message, offset, length = 1) => diagnostics.push({ message, offset, length });
    // The entry of a hash that ends at `entryEnd`.
    const checkEntry = (frame, entryEnd, isLast) => {
      const text = source.slice(frame.entryStart, entryEnd);
      const offset = frame.entryStart + (text.length - text.trimStart().length);
      if (!text.trim()) {
        if (!(isLast && frame.entries === 0)) report('Empty entry in hash.', Math.max(frame.entryStart - 1, frame.offset));
      } else if (frame.colons === 0) {
        report('Hash entry is missing ":" between key and value.', offset, text.trim().length);
      } else if (frame.colons > 1) {
        report('Hash entries must be separated by ",".', offset, text.trim().length);
      } else if (!text.slice(0, text.indexOf(':')).trim()) {
        report('Hash entry is missing its key.', offset);
      } else if (!text.slice(text.indexOf(':') + 1).trim()) {
        report('Hash entry is missing its value.', offset, text.trim().length);
      }
      frame.entries += 1;
      frame.colons = 0;
      frame.entryStart = entryEnd + 1;
    };

    const stack = [];
    let quote = null;
    let failed = false;
    for (let index = start; index < end && !failed; index += 1) {
      const character = source[index];
      const frame = stack[stack.length - 1];
      if (quote) {
        if (character === '\\') index += 1;
        else if (character === quote) quote = null;
      } else if (character === '"' || character === "'") {
        quote = character;
      } else if (closers[character]) {
        stack.push({ character, offset: index, entryStart: index + 1, colons: 0, entries: 0 });
      } else if (character === ',' && frame && frame.character === '{') {
        checkEntry(frame, index, false);
      } else if (character === ':' && frame && frame.character === '{') {
        frame.colons += 1;
      } else if (character === '}' || character === ']' || character === ')') {
        if (!frame) {
          report(`Unexpected "${character}".`, index);
          failed = true;
        } else if (closers[frame.character] !== character) {
          report(`"${frame.character}" is closed by "${character}".`, index);
          failed = true;
        } else {
          if (frame.character === '{') checkEntry(frame, index, true);
          stack.pop();
        }
      }
    }
    if (!failed && stack.length > 0) {
      const unclosed = stack[stack.length - 1];
      report(`Unclosed "${unclosed.character}".`, unclosed.offset);
    }
  };

  while ((match = expressionPattern.exec(source)) !== null) {
    const start = match.index + 2;
    if (unparsed.some((block) => start > block.open.offset + block.open.length && start < block.close.offset)) continue;
    const end = match[0][0] === '<' ? tagEnd(start) : interpolationEnd(start);
    if (end < 0) continue;
    expressionPattern.lastIndex = end + 1;
    for (const range of [{ start, end }, ...stringInterpolations(source, start, end)]) check(range.start, range.end);
  }
  return diagnostics;
}

// A string literal in the expression of a tag or interpolation that is not closed on its line.
function validateStrings(source, blocks) {
  const diagnostics = [];
  const unparsed = blocks.filter((block) => block.name === 'noparse');
  const expressionPattern = /[$#]\{|<[#@][A-Za-z_]/g;
  const interpolationEnd = repeatedScan(source, findInterpolationEnd, INTERPOLATION_SCAN);
  const nextLineBreak = nextOffsets(source, (index) => source[index] === '\n');
  let match;
  while ((match = expressionPattern.exec(source)) !== null) {
    const start = match.index + 2;
    if (unparsed.some((block) => start > block.open.offset + block.open.length && start < block.close.offset)) continue;
    const tag = match[0][0] === '<';
    let quote = null;
    let quoteOffset = 0;
    let nesting = 0;
    let parentheses = 0;
    let index = start;
    for (; index < source.length; index += 1) {
      const character = source[index];
      if (character === '\n' && quote) break;
      if (quote) {
        if (character === '\\') index += 1;
        else if (character === quote) quote = null;
        else if ((character === '$' || character === '#') && source[index + 1] === '{') {
          const close = interpolationEnd(index + 2);
          const lineBreak = nextLineBreak[index];
          if (close > 0 && (lineBreak < 0 || lineBreak >= close)) index = close;
        }
      } else if (character === '"' || character === "'") {
        quote = character;
        quoteOffset = index;
      } else if (tag) {
        if (character === '(') parentheses += 1;
        else if (character === ')') parentheses = Math.max(0, parentheses - 1);
        else if (character === '>' && parentheses === 0) break;
      } else if (character === '{') {
        nesting += 1;
      } else if (character === '}') {
        if (nesting === 0) break;
        nesting -= 1;
      }
    }
    if (quote) {
      const lineEnd = source.indexOf('\n', quoteOffset);
      const text = source.slice(quoteOffset, lineEnd < 0 ? source.length : lineEnd).trimEnd();
      diagnostics.push({ message: `Unclosed string, missing ${quote}.`, offset: quoteOffset, length: text.length });
    }
    expressionPattern.lastIndex = Math.max(index, start);
  }
  return diagnostics;
}

function tagLabel(tag, closing = false) {
  const label = `${closing ? '/' : ''}${tag.kind === 'directive' ? '#' : '@'}${tag.name}`;
  return tag.square ? `[${label}]` : `<${label}>`;
}

// Pairs the start and end tags of a template. `blocks` are the closed pairs with the
// branch tags (such as <#else>) that belong to them, and `unclosed` are the blocks
// that are still open at the end of the text, outermost first.
function templateBlocks(text, options) {
  const normalized = normalizeTemplate(text, options);
  const square = normalized.tagSyntax === 'square';
  const source = maskRawStrings(maskComments(normalized.text));
  const stack = [];
  const blocks = [];
  const diagnostics = [];
  // </@> closes the innermost macro call.
  const tagPattern = /<(\/?)#([A-Za-z_][A-Za-z0-9_-]*)|<(\/?)@([A-Za-z_][A-Za-z0-9_.-]*)|<\/@(?=\s*>)/g;
  const tagEnd = repeatedScan(source, findTagEnd, TAG_SCAN);
  let match;

  // <#sep> and <#recover> end with their parent unless they have an end tag of their own.
  const closeOptionalBlocks = (name) => {
    while (stack.length > 0 && stack[stack.length - 1].optional && stack[stack.length - 1].name !== name) stack.pop();
  };

  while ((match = tagPattern.exec(source)) !== null) {
    const end = tagEnd(tagPattern.lastIndex);
    if (end < 0) continue;

    const isDirective = match[2] !== undefined;
    const closing = isDirective ? match[1] === '/' : match[3] === '/' || match[4] === undefined;
    const name = isDirective ? match[2].toLowerCase() : match[4] || '';
    const body = source.slice(tagPattern.lastIndex, end);
    const selfClosing = !closing && /\/\s*$/.test(body);
    const directive = isDirective ? findDirective(name) : undefined;
    const isCapture = /^\s*(?:[A-Za-z_][A-Za-z0-9_]*|"[^"]*"|'[^']*')(?:\s+in\s[\s\S]+)?\s*$/.test(body);
    const opensBlock = isDirective
      ? Boolean(directive && directive.block) && !selfClosing && (directive.block !== 'capture' || isCapture)
      : !closing && !selfClosing;
    const tag = {
      name,
      kind: isDirective ? 'directive' : 'macro',
      offset: match.index,
      length: end + 1 - match.index,
      nameLength: match[0].length,
      square
    };

    if (isDirective && !directive) {
      diagnostics.push({ message: `Unknown directive ${tagLabel(tag, closing)}.`, offset: tag.offset, length: tag.nameLength });
      tagPattern.lastIndex = end + 1;
      continue;
    }
    if (isDirective && !closing) {
      const parameters = body.replace(/\/\s*$/, '').trim();
      let problem;
      if (NO_PARAMETERS.has(name) && parameters) problem = 'takes no parameters';
      else if (REQUIRED_PARAMETERS.has(name) && !parameters) problem = 'is missing its parameters';
      else if ((name === 'import' || name === 'items') && parameters && !/\bas\s+[A-Za-z_][A-Za-z0-9_]*\s*(?:,\s*[A-Za-z_][A-Za-z0-9_]*\s*)?$/.test(parameters)) {
        problem = 'needs "as name"';
      } else if ((name === 'macro' || name === 'function') && parameters && !/^[A-Za-z_][A-Za-z0-9_.-]*(?:\s|$)/.test(parameters)) {
        problem = 'needs a name';
      }
      if (problem) {
        diagnostics.push({ message: `${tagLabel(tag)} ${problem}.`, offset: tag.offset, length: tag.length });
      }
    }

    if (closing) {
      closeOptionalBlocks(name);
      const expectedIndex = name || isDirective
        ? stack.map((entry) => entry.name).lastIndexOf(name)
        : stack.map((entry) => entry.kind).lastIndexOf('macro');
      if (expectedIndex < 0) {
        const message = stack.length > 0
          ? `Closing tag ${tagLabel(tag, true)} does not match the open ${tagLabel(stack[stack.length - 1])} block.`
          : `Unexpected closing tag ${tagLabel(tag, true)}.`;
        diagnostics.push({ message, offset: tag.offset, length: tag.length });
      } else if (expectedIndex !== stack.length - 1) {
        diagnostics.push({
          message: `Block ${tagLabel(stack[stack.length - 1])} must be closed before ${tagLabel(tag, true)}.`,
          offset: tag.offset,
          length: tag.length
        });
        stack.splice(expectedIndex, 1);
      } else {
        const open = stack.pop();
        blocks.push({ name: open.name, kind: tag.kind, open, close: tag, branches: open.branches });
      }
    } else {
      const parents = isDirective ? BRANCH_PARENTS[name] : undefined;
      if (parents) {
        closeOptionalBlocks(name);
        const parent = stack[stack.length - 1];
        if (parent && parent.kind === 'directive' && parents.includes(parent.name)) {
          parent.branches.push(tag);
        } else {
          diagnostics.push({
            message: `${tagLabel(tag)} must be directly inside ${parents.map((parentName) => tagLabel({ ...tag, name: parentName })).join(' or ')}.`,
            offset: tag.offset,
            length: tag.length
          });
        }
      }
      if (opensBlock && name === 'noparse' && isDirective) {
        const closePattern = /<\/#noparse\s*>/g;
        closePattern.lastIndex = end + 1;
        const close = closePattern.exec(source);
        if (close) {
          blocks.push({
            name,
            kind: tag.kind,
            open: tag,
            close: { ...tag, offset: close.index, length: close[0].length, nameLength: '</#noparse'.length },
            branches: []
          });
          tagPattern.lastIndex = close.index + close[0].length;
          continue;
        }
      }
      if (opensBlock) stack.push({ ...tag, optional: Boolean(directive && directive.block === 'optional'), branches: [] });
    }

    tagPattern.lastIndex = end + 1;
  }

  for (const block of [...stack].reverse()) {
    if (block.optional) continue;
    diagnostics.push({
      message: `Unclosed ${block.kind === 'directive' ? 'directive' : 'macro'} ${tagLabel(block)}.`,
      offset: block.offset,
      length: block.length
    });
  }
  blocks.sort((left, right) => left.open.offset - right.open.offset);
  return { source, blocks, unclosed: stack, diagnostics };
}

const htmlVoidElements = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
  'param', 'source', 'track', 'wbr'
]);
const htmlRawTextElements = new Set(['script', 'style']);

// Like findTagEnd, for an HTML tag that can have FreeMarker tags between its attributes.
function findHtmlTagEnd(text, start) {
  let quote = null;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (quote) {
      if (character === quote) quote = null;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '<' && /^<\/?[#@]/.test(text.slice(index, index + 3))) {
      const end = findTagEnd(text, index + 1);
      if (end < 0) return -1;
      index = end;
    } else if (character === '>') {
      return index;
    }
  }
  return -1;
}

// Pairs the start and end tags of the HTML in a template that is already in the default
// syntax. `pairs` are the name offsets of the start and end tag of each closed element,
// and `unclosed` are the elements that are still open at the end of the text,
// outermost first. FreeMarker tags are skipped, so every start tag needs an end tag of
// its own, whatever directive it is in.
function htmlTags(source) {
  const stack = [];
  const pairs = [];
  const diagnostics = [];
  const report = (tag) => {
    diagnostics.push({
      message: `Unclosed HTML tag <${tag.name}>.`,
      offset: tag.offset,
      length: tag.length,
      severity: 'warning'
    });
  };

  const closingBrace = repeatedScan(source, findInterpolationEnd, INTERPOLATION_SCAN);
  for (let index = 0; index < source.length;) {
    if (source[index] !== '<') {
      if ((source[index] === '$' || source[index] === '#') && source[index + 1] === '{') {
        const interpolationEnd = closingBrace(index + 2);
        index = interpolationEnd < 0 ? index + 2 : interpolationEnd + 1;
      } else {
        index += 1;
      }
      continue;
    }
    if (source.startsWith('<!--', index) || source.startsWith('<#--', index)) {
      const commentEnd = source.indexOf('-->', index + 4);
      if (commentEnd < 0) break;
      index = commentEnd + 3;
      continue;
    }

    if (/^<\/?[#@]/.test(source.slice(index, index + 3))) {
      const tagEnd = findTagEnd(source, index + 1);
      if (tagEnd < 0) break;
      index = tagEnd + 1;
      continue;
    }

    const match = /^<(\/?)([A-Za-z][A-Za-z0-9:-]*)/.exec(source.slice(index, index + 80));
    if (!match) {
      index += 1;
      continue;
    }
    const tagEnd = findHtmlTagEnd(source, index + match[0].length);
    if (tagEnd < 0) break;
    const name = match[2];
    const lowerName = name.toLowerCase();
    const offset = index;
    index = tagEnd + 1;
    if (match[1]) {
      const openIndex = stack.map((tag) => tag.name.toLowerCase()).lastIndexOf(lowerName);
      if (openIndex >= 0) {
        const closed = stack.splice(openIndex);
        pairs.push({ open: closed[0].offset + 1, openLength: closed[0].name.length, close: offset + 2, closeLength: name.length });
        closed.slice(1).reverse().forEach(report);
      } else {
        diagnostics.push({
          message: `Unexpected closing HTML tag </${name}>.`,
          offset,
          length: index - offset,
          severity: 'warning'
        });
      }
    } else if (!htmlVoidElements.has(lowerName) && !/\/\s*$/.test(source.slice(offset, tagEnd))) {
      stack.push({ name, offset, length: match[0].length });
      if (htmlRawTextElements.has(lowerName)) {
        const rawTextEnd = source.toLowerCase().indexOf(`</${lowerName}`, index);
        index = rawTextEnd < 0 ? source.length : rawTextEnd;
      }
    }
  }

  [...stack].reverse().forEach(report);
  return { pairs, unclosed: stack, diagnostics };
}

// options.validateHtml: false leaves the HTML of the template unchecked.
function validateTemplate(text, options = {}) {
  const { source, blocks, diagnostics } = templateBlocks(text, options);
  const htmlDiagnostics = options.validateHtml === false ? [] : htmlTags(source).diagnostics;
  return [...diagnostics, ...htmlDiagnostics, ...validateBuiltins(source, blocks), ...validateHashes(source, blocks), ...validateStrings(source, blocks)];
}

module.exports = { findHtmlTagEnd, htmlTags, templateBlocks, validateTemplate };
