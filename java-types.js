// Reads the declarations of Java classes and methods, as far as a template needs them. The
// Java extension finds the classes and their members; this only takes their text apart.

const IDENTIFIER = /[A-Za-z_$\u0080-\uffff][\w$\u0080-\uffff]*/y;
const PRIMITIVES = new Set(['boolean', 'byte', 'char', 'short', 'int', 'long', 'float', 'double', 'void']);

// Blanks comments, strings, and character literals. Every other character keeps its offset.
function maskJava(text) {
  return text.replace(
    /\/\*[^]*?(?:\*\/|$)|\/\/[^\n]*|"""[^]*?(?:(?<!\\)"""|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?/g,
    (found) => found.replace(/[^\r\n]/g, ' ')
  );
}

// The offset after the bracket that closes the one at `start`, or -1.
function closeOf(text, start, end = text.length) {
  let depth = 0;
  for (let index = start; index < end; index += 1) {
    if ('([{<'.includes(text[index])) depth += 1;
    else if (')]}>'.includes(text[index]) && --depth === 0) return index + 1;
  }
  return -1;
}

// Blanks the annotations in a part of a declaration and returns their names.
function withoutAnnotations(text) {
  const names = [];
  let result = text;
  const annotation = /@\s*(?!interface\b)([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*/g;
  let match;
  while ((match = annotation.exec(text)) !== null) {
    let end = annotation.lastIndex;
    if (text[end] === '(') {
      end = closeOf(text, end);
      if (end < 0) end = text.length;
    }
    names.push({ name: match[1].split('.').pop().trim(), text: text.slice(match.index, end) });
    result = result.slice(0, match.index) + text.slice(match.index, end).replace(/[^\r\n]/g, ' ') + result.slice(end);
    annotation.lastIndex = end;
  }
  return { text: result, annotations: names };
}

// The parts of a list, separated by commas outside of brackets, as { start, end }.
function listParts(text, start, end) {
  const parts = [];
  let depth = 0;
  let from = start;
  for (let index = start; index < end; index += 1) {
    if ('([{<'.includes(text[index])) depth += 1;
    else if (')]}>'.includes(text[index])) depth -= 1;
    else if (text[index] === ',' && depth === 0) {
      parts.push({ start: from, end: index });
      from = index + 1;
    }
  }
  if (text.slice(from, end).trim()) parts.push({ start: from, end });
  return parts;
}

// Reads a type at `position.index` and moves the index behind it.
function readType(text, position, base) {
  const skip = () => { while (/\s/.test(text[position.index] || '')) position.index += 1; };
  const word = () => {
    IDENTIFIER.lastIndex = position.index;
    const match = IDENTIFIER.exec(text);
    if (match) position.index += match[0].length;
    return match && match[0];
  };
  skip();
  if (text[position.index] === '?') {
    position.index += 1;
    skip();
    const bounded = /^(extends|super)\s/.exec(text.slice(position.index));
    if (!bounded) return { name: '?', args: [], array: 0 };
    position.index += bounded[1].length;
    const bound = readType(text, position, base);
    return bound && { name: '?', bound, wildcard: bounded[1], args: [], array: 0 };
  }
  let offset = position.index;
  let name = word();
  if (!name) return undefined;
  let args = [];
  for (;;) {
    skip();
    if (text[position.index] === '<') {
      position.index += 1;
      args = [];
      skip();
      while (text[position.index] !== '>') {
        const argument = readType(text, position, base);
        if (!argument) return undefined;
        args.push(argument);
        skip();
        if (text[position.index] === ',') position.index += 1;
        else if (text[position.index] !== '>') return undefined;
      }
      position.index += 1;
      skip();
    }
    if (text[position.index] !== '.' || text.startsWith('...', position.index)) break;
    position.index += 1;
    skip();
    offset = position.index;
    const part = word();
    if (!part) return undefined;
    name += `.${part}`;
    args = [];
  }
  let array = 0;
  for (;;) {
    skip();
    const brackets = /^(?:\[\s*\]|\.\.\.)/.exec(text.slice(position.index, position.index + 40));
    if (!brackets) break;
    array += 1;
    position.index += brackets[0].length;
  }
  return { name, offset: base + offset, args, array };
}

// A type such as Map<String, List<Order>>, as { name, offset, args, array }. `base` is added to
// the offsets. Wildcards have the name ? and may have a bound.
function parseType(text, base = 0) {
  const clean = withoutAnnotations(text).text;
  const position = { index: 0 };
  const type = readType(clean, position, base);
  return type && !clean.slice(position.index).trim() ? type : undefined;
}

// The type as it is shown: without packages. `replace` gives the text for a type variable.
function formatType(type, replace = () => undefined) {
  if (type.name === '?') return type.bound ? `? ${type.wildcard} ${formatType(type.bound, replace)}` : '?';
  const parts = type.name.split('.');
  // Map.Entry keeps its outer class, java.util.Map loses its package.
  const first = parts.findIndex((part) => /^[A-Z]/.test(part));
  const name = replace(type) ?? (first > 0 ? parts.slice(first) : first < 0 ? parts.slice(-1) : parts).join('.');
  const args = type.args.length ? `<${type.args.map((argument) => formatType(argument, replace)).join(', ')}>` : '';
  return `${name}${args}${'[]'.repeat(type.array)}`;
}

// The names of the classes in a type, as { name, start, end }. Wildcards and arrays are left out.
function typeNames(type) {
  if (type.name === '?') return type.bound ? typeNames(type.bound) : [];
  const end = type.offset + type.name.length - type.name.lastIndexOf('.') - 1;
  return [
    ...(PRIMITIVES.has(type.name) ? [] : [{ name: type.name, start: end - type.name.length, end }]),
    ...type.args.flatMap(typeNames)
  ];
}

// The type parameters between < and >, as { name, bound }.
function typeParameters(text, start, end) {
  return listParts(text, start, end).flatMap((part) => {
    const match = /^\s*([A-Za-z_$][\w$]*)\s*(?:extends\s+([^&]*))?/.exec(withoutAnnotations(text.slice(part.start, part.end)).text);
    if (!match) return [];
    const boundStart = match[2] === undefined ? 0 : part.start + match[0].length - match[2].length;
    return [{ name: match[1], bound: match[2] === undefined ? undefined : parseType(match[2], boundStart) }];
  });
}

// The parameters of a method or a record between ( and ).
function parameterList(text, start, end) {
  return listParts(text, start, end).flatMap((part) => {
    const clean = withoutAnnotations(text.slice(part.start, part.end)).text.replace(/\bfinal\b/, '     ');
    const match = /^([^]*?[\s>\].])([A-Za-z_$\u0080-\uffff][\w$\u0080-\uffff]*)\s*((?:\[\s*\]\s*)*)$/.exec(clean);
    const type = match && parseType(match[1], part.start);
    if (!type) return [];
    type.array += (match[3].match(/\[/g) || []).length;
    return [{ name: match[2], type, varargs: match[1].includes('...'), offset: part.start + match[1].length }];
  });
}

// A method declaration in masked text. `start` is the start of the declaration, and the name is
// at `nameOffset`.
function parseMethod(text, start, nameOffset, nameLength) {
  const { text: before, annotations } = withoutAnnotations(text.slice(start, nameOffset));
  let typeStart = 0;
  const modifiers = /^(?:\s*(?:public|protected|private|static|final|abstract|default|synchronized|native|strictfp)\b)*\s*/.exec(before)[0];
  typeStart = modifiers.length;
  let typeParams = [];
  if (before[typeStart] === '<') {
    const end = closeOf(before, typeStart);
    if (end > 0) {
      typeParams = typeParameters(text, start + typeStart + 1, start + end - 1);
      typeStart = end;
    }
  }
  const opening = text.indexOf('(', nameOffset + nameLength);
  const closing = opening < 0 ? -1 : closeOf(text, opening);
  return {
    isPublic: /\bpublic\b/.test(modifiers),
    isPrivate: /\b(?:private|protected)\b/.test(modifiers),
    isStatic: /\bstatic\b/.test(modifiers),
    annotations: annotations.map(({ name }) => name),
    typeParams,
    type: parseType(before.slice(typeStart), start + typeStart),
    params: closing < 0 ? [] : parameterList(text, opening + 1, closing - 1)
  };
}

// A field declaration in masked text, up to the name of the field.
function parseField(text, start, nameOffset) {
  const { text: before, annotations } = withoutAnnotations(text.slice(start, nameOffset));
  const modifiers = /^(?:\s*(?:public|protected|private|static|final|transient|volatile)\b)*\s*/.exec(before)[0];
  return {
    isStatic: /\bstatic\b/.test(modifiers),
    annotations,
    type: parseType(before.slice(modifiers.length), start + modifiers.length)
  };
}

// The declaration of a class up to its body, in masked text.
function classHeader(text, start, nameOffset, nameLength) {
  const { text: before, annotations } = withoutAnnotations(text.slice(start, nameOffset));
  const keyword = /(@\s*interface|class|interface|enum|record)\s*$/.exec(before);
  let index = nameOffset + nameLength;
  const skip = () => { while (/\s/.test(text[index] || '')) index += 1; };
  skip();
  let typeParams = [];
  if (text[index] === '<') {
    const end = closeOf(text, index);
    if (end > 0) {
      typeParams = typeParameters(text, index + 1, end - 1);
      index = end;
      skip();
    }
  }
  let components = [];
  if (text[index] === '(') {
    const end = closeOf(text, index);
    if (end > 0) {
      components = parameterList(text, index + 1, end - 1);
      index = end;
    }
  }
  const body = text.indexOf('{', index);
  const rest = text.slice(index, body < 0 ? text.length : body);
  const supers = [];
  const clauses = /\b(extends|implements|permits)\b/g;
  let match;
  while ((match = clauses.exec(rest)) !== null) {
    const from = clauses.lastIndex;
    const next = /\b(?:implements|permits)\b/.exec(rest.slice(from));
    const to = next ? from + next.index : rest.length;
    // The bound of a wildcard, as in extends Base<? extends X>, is part of the clause.
    clauses.lastIndex = to;
    if (match[1] === 'permits') continue;
    for (const part of listParts(text, index + from, index + to)) {
      const type = parseType(text.slice(part.start, part.end), part.start);
      if (type) supers.push(type);
    }
  }
  return {
    keyword: keyword ? keyword[1].replace(/\s/g, '') : 'class',
    annotations: annotations.map(({ name }) => name),
    typeParams,
    components,
    supers
  };
}

// The property that a method without parameters gives to a template: name for getName(). Like
// java.beans.Introspector, which FreeMarker uses, isX() only counts if it returns a boolean.
function beanProperty(methodName, returnType) {
  if (returnType === 'void') return undefined;
  const match = /^get(.+)$/.exec(methodName) || (returnType === 'boolean' && /^is(.+)$/.exec(methodName));
  if (!match) return undefined;
  return /^[A-Z]{2}/.test(match[1]) ? match[1] : match[1][0].toLowerCase() + match[1].slice(1);
}

module.exports = { PRIMITIVES, beanProperty, classHeader, formatType, maskJava, parseField, parseMethod, parseType, typeNames };
