const { findTagEnd, isLoopVariable } = require('./template-index');
const { EXPRESSION_DIRECTIVES, expressionRegions, identifiers } = require('./semantic-tokens');
const { displayText } = require('./syntax');
const { templateBlocks } = require('./validator');

// Works out the Java type of an expression such as user.getOrders(3)[0].total, starting at the
// variables whose types the template declares.

const NAME = /[A-Za-z0-9_$]/;
// Built-ins that give a sequence with the same elements, or one of its elements.
const SAME_TYPE = new Set(['sort', 'sort_by', 'sortBy', 'reverse', 'filter', 'take_while', 'takeWhile', 'drop_while', 'dropWhile', 'sequence', 'default', 'if_exists']);
const ELEMENT_TYPE = new Set(['first', 'last', 'min', 'max']);
const MAX_DEPTH = 20;

// Replaces strings with quotes, so that nothing in them is read as code.
function maskStrings(text) {
  return text.replace(/"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?/g, (found) => found.replace(/[^\n]/g, '"'));
}

// The offsets of ${, #{, <#, and <@. The names of a template are asked for one after another.
let lastOpenings = { source: '', offsets: [] };
function openingsOf(source) {
  if (lastOpenings.source !== source) {
    lastOpenings = { source, offsets: [...source.matchAll(/[$#]\{|<[#@]/g)].map((match) => match.index) };
  }
  return lastOpenings.offsets;
}

// The start of the expression that an offset is in: after ${ or the name of the tag. An offset
// in the text of the template is returned as it is.
function expressionStart(source, offset) {
  const openings = openingsOf(source);
  let low = 0;
  let high = openings.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (openings[middle] < offset) low = middle + 1;
    else high = middle;
  }
  for (let index = low - 1; index >= 0; index -= 1) {
    const start = openings[index];
    if (source[start + 1] !== '{') {
      const end = findTagEnd(source, start + 2);
      if (end >= 0 && end < offset) return offset;
      return start + 2 + /^[\w.-]*/.exec(source.slice(start + 2, offset))[0].length;
    }
    // An interpolation that ends before the offset is in a string of the expression.
    const content = source.slice(start + 2, offset);
    if ((content.match(/\}/g) || []).length <= (content.match(/\{/g) || []).length) return start + 2;
  }
  return offset;
}

function openingBracket(text, closing, start) {
  let depth = 0;
  for (let index = closing; index >= start; index -= 1) {
    if (')]}'.includes(text[index])) depth += 1;
    else if ('([{'.includes(text[index]) && --depth === 0) return index;
  }
  return -1;
}

function argumentCount(text, start, end) {
  if (!text.slice(start, end).trim()) return 0;
  let count = 1;
  let depth = 0;
  for (let index = start; index < end; index += 1) {
    if ('([{'.includes(text[index])) depth += 1;
    else if (')]}'.includes(text[index])) depth -= 1;
    else if (text[index] === ',' && depth === 0) count += 1;
  }
  return count;
}

// The steps of the expression that ends at `end`, such as a, .b(), ?first, and [0], or undefined
// if it is not made of such steps. `start` is how far back the expression may reach.
function chainBefore(source, end, start = expressionStart(source, end)) {
  const text = maskStrings(source.slice(start, end));
  const steps = [];
  let index = text.length;
  const skip = () => { while (index > 0 && /\s/.test(text[index - 1])) index -= 1; };
  let call;
  for (;;) {
    skip();
    const character = text[index - 1];
    if (character === ')' || character === ']') {
      if (call) return undefined;
      const opening = openingBracket(text, index - 1, 0);
      if (opening < 0) return undefined;
      const content = { start: start + opening + 1, end: start + index - 1 };
      let before = opening;
      while (before > 0 && /\s/.test(text[before - 1])) before -= 1;
      const operand = before > 0 && (NAME.test(text[before - 1]) || ')]'.includes(text[before - 1]));
      if (character === ']') {
        if (!operand) return undefined;
        steps.unshift({ kind: 'index', ...content });
      } else if (operand && NAME.test(text[before - 1])) {
        call = { args: argumentCount(text, opening + 1, index - 1), open: start + opening };
      } else if (operand) {
        return undefined;
      } else {
        steps.unshift({ kind: 'group', ...content });
        return { steps, start: start + opening };
      }
      index = opening;
      continue;
    }
    if (!character || !NAME.test(character)) return undefined;
    const nameEnd = index;
    while (index > 0 && NAME.test(text[index - 1])) index -= 1;
    const name = text.slice(index, nameEnd);
    if (/^[0-9]/.test(name)) return undefined;
    const step = { name, offset: start + index, call };
    call = undefined;
    const nameStart = index;
    skip();
    const before = text[index - 1];
    if (before === '.' && text[index - 2] !== '.') {
      steps.unshift({ ...step, kind: 'member' });
      index -= 1;
    } else if (before === '?' && text[index - 2] !== '?') {
      steps.unshift({ ...step, kind: 'builtin' });
      index -= 1;
    } else {
      steps.unshift({ ...step, kind: 'name' });
      return { steps, start: start + nameStart };
    }
  }
}

// The steps of a whole expression. A default value (a!"") does not change the type.
function chainOf(text) {
  const masked = maskStrings(text);
  const withoutDefault = /^([^]*[^!=\s])\s*!\s*(?:"+|\[\s*\]|\{\s*\}|\(\s*\))?\s*$/.exec(masked);
  const end = withoutDefault ? withoutDefault[1].length : text.trimEnd().length;
  const chain = chainBefore(text, end, 0);
  return chain && !text.slice(0, chain.start).trim() ? chain.steps : undefined;
}

class TemplateTypes {
  // `index` knows the templates, and `java` the classes.
  constructor(index, java) {
    this.index = index;
    this.java = java;
    this.blocks = new WeakMap();
  }

  // The blocks of a template, innermost first.
  blocksAround(record, offset) {
    if (!this.blocks.has(record)) {
      const { blocks, unclosed } = templateBlocks(record.source, { tagSyntax: 'angleBracket' });
      this.blocks.set(record, [
        ...blocks,
        ...unclosed.map((open) => ({ name: open.name, kind: open.kind, open, close: { offset: Infinity } }))
      ].sort((left, right) => right.open.offset - left.open.offset));
    }
    return this.blocks.get(record).filter(({ open, close }) => offset >= open.offset + open.length && offset <= close.offset);
  }

  // The variables that a template and the ones it includes assign, by their names.
  assignments(record) {
    // The index forgets its model variables whenever a template changes.
    if (this.assignmentsFrom !== this.index.modelVariablesOf) {
      this.assignmentsFrom = this.index.modelVariablesOf;
      this.assignmentsOf = new WeakMap();
    }
    if (!this.assignmentsOf.has(record)) {
      const byName = new Map();
      for (const declaration of this.index.includedSymbols(record)) {
        const { symbol } = declaration;
        if (symbol.kind !== 'variable' || isLoopVariable(symbol) || /^[<[]#local\b/.test(symbol.declaration || '')) continue;
        if (!byName.has(symbol.name)) byName.set(symbol.name, []);
        byName.get(symbol.name).push(declaration);
      }
      this.assignmentsOf.set(record, byName);
    }
    return this.assignmentsOf.get(record);
  }

  // What declares the variable that a name stands for at an offset, as { kind }: 'lambda' with the
  // `steps` of its sequence, 'loop' with the `listed` expression, 'assigned' with the
  // `declaration`, 'opaque' for something without a type, or 'model' for the data model.
  binding(record, name, offset) {
    const pattern = name.replace(/\$/g, '\\$');
    // <#assign user = user.best> reads the variable from before the tag.
    const inEffect = ({ symbol }) => {
      const end = symbol.offset < offset ? findTagEnd(record.source, symbol.offset) : -1;
      return end >= 0 && end < offset;
    };

    // x -> x.paid
    const start = expressionStart(record.source, offset);
    const before = displayText(maskStrings(record.source.slice(start, offset)));
    const lambda = new RegExp(`(?<![\\w.])(?:${pattern}|\\(\\s*${pattern}\\s*\\))\\s*->`).exec(before);
    if (lambda) {
      const opening = before.lastIndexOf('(', lambda.index - 1);
      const chain = opening > 0 && chainBefore(record.source, start + opening, start);
      if (!chain || chain.steps[chain.steps.length - 1].kind !== 'builtin') return { kind: 'opaque' };
      return { kind: 'lambda', steps: chain.steps.slice(0, -1) };
    }

    const around = this.blocksAround(record, offset);
    for (let index = 0; index < around.length; index += 1) {
      const { name: tag, kind, open } = around[index];
      const body = record.source.slice(open.offset + open.nameLength, open.offset + open.length - 1);
      if (kind !== 'directive') {
        const semicolon = body.lastIndexOf(';');
        if (semicolon >= 0 && new RegExp(`\\b${pattern}\\b`).test(maskStrings(body).slice(semicolon))) return { kind: 'opaque' };
      } else if (tag === 'list' || tag === 'items') {
        const loop = /^([^]*?)\bas\s+([A-Za-z_]\w*)(?:\s*,\s*([A-Za-z_]\w*))?\s*$/.exec(body);
        if (!loop || (loop[2] !== name && loop[3] !== name)) continue;
        const list = tag === 'list' ? around[index] : around.slice(index + 1).find((block) => block.name === 'list');
        if (!list) return { kind: 'opaque' };
        return {
          kind: 'loop',
          offset: list.open.offset,
          listed: tag === 'list' ? loop[1]
            : record.source.slice(list.open.offset + list.open.nameLength, list.open.offset + list.open.length - 1),
          part: !loop[3] ? 'element' : loop[2] === name ? 'key' : 'value'
        };
      } else if (tag === 'macro' || tag === 'function') {
        const local = record.symbols.filter((symbol) => symbol.kind === 'variable' && symbol.name === name
          && /^[<[]#local\b/.test(symbol.declaration || '') && symbol.offset > open.offset && inEffect({ symbol })).pop();
        if (local) return { kind: 'assigned', declaration: { record, symbol: local } };
        if (new RegExp(`(?<![\\w.=])${pattern}(?:\\s*=|\\s*\\.\\.\\.|[\\s,)]|$)`).test(maskStrings(body).replace(/^\s*[\w.-]+/, ''))) return { kind: 'opaque' };
        break;
      }
    }

    if (this.index.importDirective(record, name)) return { kind: 'opaque' };
    const declarations = this.assignments(record).get(name) || [];
    const own = declarations.filter((declaration) => declaration.record === record);
    const declaration = own.filter(inEffect).pop() || declarations.find((candidate) => candidate.record !== record);
    if (declaration) return { kind: 'assigned', declaration };
    // An assignment further down may have been made when a macro is called.
    const later = own.find(({ symbol }) => symbol.offset > offset);
    return { kind: 'model', later };
  }

  // The type of the variable that a name stands for at an offset, or undefined.
  async variableType(record, name, offset, depth = 0) {
    if (depth > MAX_DEPTH) return undefined;
    const binding = this.binding(record, name, offset);
    if (binding.kind === 'opaque') return undefined;
    if (binding.kind === 'lambda') return this.elementOf(await this.chainType(record, binding.steps, offset, record.source, depth + 1));
    if (binding.kind === 'loop') {
      const steps = chainOf(binding.listed);
      const type = steps && await this.chainType(record, steps, binding.offset, binding.listed, depth + 1);
      const description = type && await this.java.describe(type);
      return description && description[binding.part];
    }
    const modelType = binding.kind === 'model' ? await this.modelType(record, name) : undefined;
    if (modelType) return modelType;
    const declaration = binding.declaration || binding.later;
    if (!declaration || typeof declaration.symbol.value !== 'string') return undefined;
    // The text between <#assign x> and </#assign> is not an expression.
    if (/^[<[]#assign\s+\w+\s*[>\]]/.test(declaration.symbol.declaration)) return undefined;
    const steps = chainOf(declaration.symbol.value);
    return steps && this.chainType(declaration.record, steps, declaration.symbol.offset, declaration.symbol.value, depth + 1);
  }

  // Where a template reads a variable of the data model, as offsets.
  modelVariableUses(record, name) {
    const { source } = record;
    const uses = [];
    for (const region of expressionRegions(source)) {
      if (region.closing || (region.kind === '#' && !EXPRESSION_DIRECTIVES.has(region.name))) continue;
      const text = maskStrings(source.slice(region.start, region.end));
      // The loop variables of <#list users as user> and <@macro ; user> are declared there.
      const declared = region.kind === '@' ? text.lastIndexOf(';')
        : region.name === 'list' || region.name === 'items' ? text.search(/\bas\s+\w+\s*(?:,\s*\w+\s*)?$/) : -1;
      const end = declared < 0 ? region.end : region.start + declared;
      for (const found of identifiers(source, region.start, end)) {
        if (found.name !== name || found.member || found.assigned || found.call) continue;
        // The parameter of x -> x.paid
        if (/^\s*\)?\s*->/.test(displayText(source.slice(found.end, found.end + 20)))) continue;
        if (this.binding(record, name, found.offset).kind === 'model') uses.push(found.offset);
      }
    }
    return [...new Set(uses)].sort((left, right) => left - right);
  }

  // The type of a variable of the data model, by its own comment or as a member of the root.
  async modelType(record, name) {
    const variables = this.index.modelVariables(record);
    const declared = variables.find((variable) => variable.name === name);
    if (declared) return this.java.typeFromTemplate(declared.type, declared.record.uri);
    const member = await this.rootMember(record, name);
    return member && member.type;
  }

  // The property of the root of the data model (name="") with a name.
  async rootMember(record, name) {
    for (const root of await this.rootDescriptions(record)) {
      if (root && root.properties.has(name)) return root.properties.get(name);
    }
    return undefined;
  }

  rootDescriptions(record) {
    return Promise.all(this.index.modelVariables(record).filter((variable) => variable.name === '').map((variable) => {
      const type = this.java.typeFromTemplate(variable.type, variable.record.uri);
      return type && this.java.describe(type);
    }));
  }

  async elementOf(type) {
    const description = type && await this.java.describe(type);
    return description && description.element;
  }

  // The type of the steps of an expression. `text` is where their offsets lead.
  async chainType(record, steps, offset, text, depth = 0) {
    if (depth > MAX_DEPTH) return undefined;
    let type;
    for (const step of steps) {
      if (step.kind === 'group') {
        const inner = chainOf(text.slice(step.start, step.end));
        type = inner && await this.chainType(record, inner, offset, text.slice(step.start, step.end), depth + 1);
      } else if (step.kind === 'name') {
        if (step.call) {
          const roots = (await this.rootDescriptions(record)).filter(Boolean);
          type = roots.length ? this.returnType({ methods: roots.flatMap(({ methods }) => methods) }, step) : undefined;
        } else {
          type = await this.variableType(record, step.name, offset, depth);
        }
      } else if (step.kind === 'builtin') {
        if (ELEMENT_TYPE.has(step.name)) type = await this.elementOf(type);
        else if (step.name === 'keys' || step.name === 'values') {
          const description = await this.java.describe(type);
          const entry = description && description[step.name === 'keys' ? 'key' : 'value'];
          type = entry && { ...entry, raw: { ...entry.raw, array: entry.raw.array + 1 } };
        } else if (!SAME_TYPE.has(step.name)) type = undefined;
      } else {
        const description = await this.java.describe(type);
        if (!description) return undefined;
        const literal = step.kind === 'index' && /^\s*(["'])([^"'\\]*)\1\s*$/.exec(text.slice(step.start, step.end));
        const name = step.kind === 'index' ? literal && literal[2] : step.name;
        if (step.call) type = this.returnType(description, step);
        else if (description.category === 'hash') type = description.value;
        else if (step.kind === 'index' && !literal) type = /\.\./.test(text.slice(step.start, step.end)) ? type : description.element;
        else if (description.properties.has(name)) type = description.properties.get(name).type;
        else type = undefined;
      }
      if (!type) return undefined;
    }
    return type;
  }

  // The overloads of a method that take a number of arguments.
  overloads(description, name, count) {
    return description.methods.filter((method) => method.name === name && (method.params.length === count
      || (method.params.some(({ varargs }) => varargs) && count >= method.params.length - 1)));
  }

  // What a call returns. Overloads with different types leave it open.
  returnType(description, { name, call }) {
    const types = this.overloads(description, name, call.args).map(({ type }) => type);
    return new Set(types.map((type) => this.java.display(type))).size === 1 ? types[0] : undefined;
  }

  // The type of the expression before an offset of a template, such as user.address| or user?|
  async typeBefore(record, offset, start) {
    const chain = chainBefore(record.source, offset, start);
    return chain && this.chainType(record, chain.steps, chain.start, record.source);
  }

  // The object whose member is named at an offset: the description of user for user.|name. `offset`
  // is the start of the name.
  async ownerAt(record, offset, start) {
    const before = record.source.slice(0, offset).trimEnd();
    if (!before.endsWith('.') || before.endsWith('..')) return undefined;
    const type = await this.typeBefore(record, before.length - 1, start);
    const description = type && await this.java.describe(type);
    return description && { type, description };
  }
}

module.exports = { TemplateTypes, chainBefore, chainOf, expressionStart };
