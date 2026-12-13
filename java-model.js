const vscode = require('vscode');
const { PRIMITIVES, beanProperty, classHeader, formatType, maskJava, parseField, parseMethod, parseType } = require('./java-types');

// Asks the Java extension for classes and their members, with the commands that VS Code has for
// every language. Nothing is compiled here.
//
// A type is a reference { raw, uri, env, near }: `raw` is the type as it is written (parseType),
// `uri` the Java file it is written in, and `env` what the type variables there stand for. A type
// from a template has no `uri`; its names are qualified, and `near` is the template.

// The first one that is installed is asked.
const JAVA_EXTENSIONS = ['redhat.java', 'oracle.oracle-java'];
// Oracle's command for the links in stack traces. It is the only way to the source of a library
// class by its name, and is there once its server runs.
const ORACLE_SOURCE_COMMAND = 'jdk.resolve.stacktrace.location';

const NUMBERS = ['Number', 'Byte', 'Short', 'Integer', 'Long', 'Float', 'Double'].map((name) => `java.lang.${name}`)
  .concat(['java.math.BigDecimal', 'java.math.BigInteger', 'java.util.concurrent.atomic.AtomicInteger', 'java.util.concurrent.atomic.AtomicLong']);
// What FreeMarker turns these classes and their subclasses into. They lose their Java members,
// and the members of an opaque one are not those of its class.
const CATEGORIES = new Map([
  ...NUMBERS.map((name) => [name, 'number']),
  ['java.lang.String', 'string'],
  ['java.lang.Character', 'string'],
  ['java.lang.Boolean', 'boolean'],
  ['java.util.Date', 'date'],
  ['java.util.Map', 'hash'],
  ['java.util.Collection', 'sequence'],
  ['java.util.Iterator', 'sequence'],
  ['java.util.Enumeration', 'sequence'],
  ['org.w3c.dom.Node', 'opaque'],
  ['freemarker.template.TemplateModel', 'opaque']
]);
// Classes that need not be read, since nothing but their category matters.
const SIMPLE_CATEGORIES = new Set(['number', 'string', 'boolean', 'date']);
// Common classes of the JDK, whose sources may not be installed: their type variables and their
// superclass or interface.
const KNOWN_CLASSES = new Map([
  ...[...CATEGORIES.keys()].map((fqn) => [fqn, [{ 'java.util.Map': ['K', 'V'] }[fqn] || (/^java\.util\.(?!Date|concurrent)/.test(fqn) ? ['E'] : [])]]),
  ...['List', 'Set', 'SortedSet', 'NavigableSet', 'Queue', 'Deque', 'ArrayList', 'LinkedList', 'HashSet', 'LinkedHashSet', 'TreeSet', 'ArrayDeque', 'Vector']
    .map((name) => [`java.util.${name}`, [['E'], 'java.util.Collection<E>']]),
  ...['SortedMap', 'NavigableMap', 'HashMap', 'LinkedHashMap', 'TreeMap', 'EnumMap', 'Hashtable', 'concurrent.ConcurrentMap', 'concurrent.ConcurrentHashMap']
    .map((name) => [`java.util.${name}`, [['K', 'V'], 'java.util.Map<K, V>']]),
  ...['Date', 'Time', 'Timestamp'].map((name) => [`java.sql.${name}`, [[], 'java.util.Date']])
]);
// The members every object has.
const OBJECT_MEMBERS = new Set(['class', 'getClass', 'hashCode', 'equals', 'toString', 'notify', 'notifyAll', 'wait']);

function unqualified(symbolName) {
  return /^[^\s(<]*/.exec(symbolName)[0];
}

// The qualified name of a class from the JDK or a JAR: jdt://contents/java.base/java.util/List.java
// for Red Hat, jar:file:/jdk/lib/src.zip!/java.base/java/util/List.java for Oracle
function libraryClassName(uri) {
  if (uri.scheme === 'jar') {
    const entry = /!\/(?:[^/]*\.[^/]*\/)?([^!]+)\.java$/.exec(uri.path);
    return entry ? entry[1].replace(/\//g, '.') : undefined;
  }
  if (uri.scheme !== 'jdt') return undefined;
  const match = /\/([^/]+)\/([^/]+)\.(?:java|class)$/.exec(uri.path);
  return match ? `${match[1]}.${match[2]}` : undefined;
}

// A class of which no more than the name is known.
function emptyClass(fqn, uri, position) {
  return { name: fqn.split('.').pop(), fqn, uri, position, keyword: 'class', typeParams: [], components: [], supers: [], methods: [], fields: [], annotations: [] };
}

function isJavaFile(uri) {
  return Boolean(elementName(uri)) || uri.scheme === 'jdt' || /\.(?:java|class)$/.test(uri.path || uri.fsPath);
}

// Oracle names a class by the root of its sources or its JAR: file:/project/src/?CLASS#com.example.User
function elementName(uri) {
  return /^[A-Z_]+$/.test(uri.query || '') && uri.fragment ? uri.fragment.replace(/\$/g, '.') : undefined;
}

function commonPrefix(left, right) {
  let length = 0;
  while (length < left.length && left[length] === right[length]) length += 1;
  return length;
}

class JavaModel {
  // `onChange` is called when the answers may be different from now on.
  constructor(onChange = () => undefined) {
    this.onChange = onChange;
    this.subscriptions = [];
    this.pollInterval = 1500;
    this.state = 'off';
    this.clear();
  }

  // Whether the Java extension has read the project, so that a class it does not find is missing.
  get ready() {
    return this.state === 'ready';
  }

  // Starts the Java extension, unless that has been done. Called once a template declares a
  // type, so that nothing happens in other projects.
  start() {
    if (this.state !== 'off') return;
    const extension = JAVA_EXTENSIONS.map((id) => vscode.extensions.getExtension(id)).find(Boolean);
    if (!extension) {
      // Another Java extension may answer the same commands.
      this.state = 'unknown';
      return;
    }
    this.state = 'starting';
    // The publisher is written as "Oracle" there.
    if (extension.id.toLowerCase() === 'oracle.oracle-java') {
      this.oracle = true;
      this.started = Promise.resolve(extension.activate()).then(() => this.waitForOracle()).catch(() => { this.state = 'unknown'; });
      return;
    }
    this.started = Promise.resolve(extension.activate()).then(async (api) => {
      if (!api || typeof api.serverReady !== 'function') {
        this.state = 'unknown';
        return;
      }
      for (const event of ['onDidClasspathUpdate', 'onDidProjectsImport', 'onDidProjectsDelete']) {
        if (typeof api[event] === 'function') this.subscriptions.push(api[event](() => this.changed()));
      }
      await api.serverReady();
      this.state = 'ready';
      this.changed();
    }).catch(() => { this.state = 'unknown'; });
  }

  // Oracle's extension does not tell when it has read the project. That is when its server runs
  // and finds a class of the project.
  async waitForOracle() {
    const files = await vscode.workspace.findFiles('**/*.java', '**/{node_modules,.git,target,build}/**', 20);
    const names = files.map(({ path }) => path.split('/').pop().slice(0, -'.java'.length)).filter((name) => /^[A-Z]\w*$/.test(name));
    for (let attempt = 0; attempt < 200 && !this.disposed; attempt += 1) {
      if ((await vscode.commands.getCommands(true)).includes(ORACLE_SOURCE_COMMAND)) {
        if (!names.length) break;
        // One of the files may not belong to the sources of the project.
        const wanted = names[attempt % names.length];
        const symbols = await vscode.commands.executeCommand('vscode.executeWorkspaceSymbolProvider', wanted).then((found) => found || [], () => []);
        if (symbols.some(({ name, location }) => name === wanted && isJavaFile(location.uri))) {
          this.state = 'ready';
          this.changed();
          // The classes of the libraries may come a little later.
          this.recheck = setTimeout(() => this.changed(), 10 * this.pollInterval);
          return;
        }
      }
      await new Promise((resolve) => { this.poll = setTimeout(resolve, this.pollInterval); });
    }
    this.state = 'unknown';
  }

  // The classes that a variable may have by its name: User for currentUser, and Order for orders,
  // as { classes, plural }.
  async classesForVariable(name) {
    this.start();
    await this.started;
    const capital = (word) => word[0].toUpperCase() + word.slice(1);
    const lastWord = /[A-Z]?[^A-Z_]*_*$/.exec(name)[0] || name;
    for (const word of new Set([capital(name), capital(lastWord)])) {
      const singular = word.replace(/ies$/, 'y').replace(/(?<=s|x|z|ch|sh)es$/, '').replace(/(?<=[^s])s$/, '');
      for (const candidate of new Set([word, singular])) {
        const classes = (await this.searchClasses(candidate)).filter((found) => found.name === candidate
          && !/^(?:javax?|jdk|sun|com\.sun)\./.test(found.fqn));
        const own = classes.filter(({ inProject }) => inProject);
        if (classes.length) return { classes: (own.length ? own : classes).map(({ fqn }) => fqn).sort(), plural: candidate !== word };
      }
    }
    return { classes: [], plural: false };
  }

  // A Java extension was installed, removed, enabled, or disabled.
  restart() {
    if (this.state !== 'unknown') return;
    this.changed();
    this.state = 'off';
  }

  clear() {
    this.files = new Map();
    this.names = new Map();
    this.locations = new Map();
    this.types = new Map();
    this.descriptions = new WeakMap();
  }

  // Java files were changed. The Java extension needs a moment to read them.
  changed() {
    if (this.state === 'off') return;
    this.clear();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.clear();
      this.onChange();
    }, 500);
  }

  dispose() {
    this.disposed = true;
    for (const timer of [this.timer, this.poll, this.recheck]) clearTimeout(timer);
  }

  // The answer for a key is worked out once. After a failure it is asked again, and so it is
  // after no answer while the Java extension still reads the project.
  cached(cache, key, work) {
    if (!cache.has(key)) {
      cache.set(key, work().then((answer) => {
        // Nor does Oracle's extension tell when the libraries of the project have changed.
        const open = answer === undefined || (this.oracle && answer.unreadable);
        if (open && (!this.ready || this.oracle)) cache.delete(key);
        return answer;
      }, (error) => {
        cache.delete(key);
        throw error;
      }));
    }
    return cache.get(key);
  }

  // The classes of a Java file, the nested ones too.
  file(uri) {
    return this.cached(this.files, uri.toString(), async () => {
      const document = await vscode.workspace.openTextDocument(uri);
      const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', uri);
      if (!symbols || !symbols.length) return undefined;
      const text = maskJava(document.getText());
      const classes = [];
      const { Class, Enum, Interface, Method, Field, Package } = vscode.SymbolKind;
      // Oracle's package symbol only has the last part of the name.
      const packageSymbol = symbols.find((symbol) => symbol.kind === Package);
      const packageName = (/^\s*package\s+([\w.]+)\s*;/m.exec(text) || [])[1] || (packageSymbol && packageSymbol.name);
      const add = (symbol, owner) => {
        const name = unqualified(symbol.name);
        const start = document.offsetAt(symbol.range.start);
        const nameOffset = document.offsetAt(symbol.selectionRange.start);
        const header = classHeader(text, start, nameOffset, name.length);
        const info = {
          ...header,
          name,
          fqn: owner ? `${owner}.${name}` : name,
          uri,
          position: symbol.selectionRange.start,
          offset: nameOffset,
          methods: [],
          fields: []
        };
        classes.push(info);
        for (const child of symbol.children || []) {
          if ([Class, Enum, Interface].includes(child.kind)) {
            add(child, info.fqn);
            continue;
          }
          if (child.kind !== Method && child.kind !== Field) continue;
          const childName = unqualified(child.name);
          const childStart = document.offsetAt(child.range.start);
          const childOffset = document.offsetAt(child.selectionRange.start);
          // Generated code, as that of Lombok, has no text of its own.
          if (text.slice(childOffset, childOffset + childName.length) !== childName) continue;
          const common = {
            name: childName,
            position: child.selectionRange.start,
            deprecated: Boolean(child.tags && child.tags.length)
          };
          if (child.kind === Method) {
            const method = parseMethod(text, childStart, childOffset, childName.length);
            info.methods.push({ ...common, ...method, deprecated: common.deprecated || method.annotations.includes('Deprecated') });
          }
          else if (info.keyword !== 'record') info.fields.push({ ...common, ...parseField(text, childStart, childOffset) });
        }
        for (const component of info.components) component.position = document.positionAt(component.offset);
      };
      for (const symbol of symbols) {
        if ([Class, Enum, Interface].includes(symbol.kind)) add(symbol, packageName);
      }
      return { uri, classes };
    });
  }

  // Stands for a class of which only the name matters.
  simpleClass(uri, position) {
    const fqn = libraryClassName(uri);
    if (!SIMPLE_CATEGORIES.has(CATEGORIES.get(fqn))) return undefined;
    return emptyClass(fqn, uri, position);
  }

  // The class with a qualified name such as com.example.User or java.util.Map.Entry.
  classNamed(name, near) {
    const fqn = name.replace(/\$/g, '.');
    return this.cached(this.names, `${near ? near.fsPath : ''}\n${fqn}`, async () => {
      const symbols = await vscode.commands.executeCommand('vscode.executeWorkspaceSymbolProvider', fqn) || [];
      const found = symbols.filter(({ name: symbolName, containerName, location }) => {
        // Oracle's symbols have the simple name, so User would match any class of that name.
        const element = elementName(location.uri);
        if (element) return element === fqn;
        return isJavaFile(location.uri) && (symbolName === fqn || `${containerName}.${symbolName}` === fqn);
      });
      // Modules of a project may have a class of the same name.
      const closeness = ({ location }) => (near ? commonPrefix(location.uri.fsPath, near.fsPath) : 0);
      found.sort((left, right) => closeness(right) - closeness(left));
      if (!found.length) return await this.unsavedClass(fqn) || this.nestedClass(fqn, near);
      const { uri, range } = found[0].location;
      if (elementName(uri)) return this.oracleClass(fqn, uri, near);
      const simple = this.simpleClass(uri, range.start);
      if (simple) return simple;
      const file = await this.file(uri);
      return file && file.classes.find((info) => info.fqn === fqn);
    });
  }

  // Oracle's extension finds Map.Entry only as a part of Map.
  async nestedClass(fqn, near) {
    const outer = /^(.*\.[A-Z]\w*)\.[A-Z]\w*$/.exec(fqn);
    const owner = this.oracle && outer && await this.classNamed(outer[1], near);
    // Without sources, it cannot be told whether there is such a class.
    if (owner && !owner.position) return { ...emptyClass(fqn, owner.uri), unreadable: true };
    const file = owner && await this.file(owner.uri);
    return file ? file.classes.find((info) => info.fqn === fqn) : undefined;
  }

  // The class at an address of Oracle's extension. Its source is in a folder of the project or
  // in the sources of a library. Without sources, all that is known is that the class exists,
  // and it has no `position`.
  async oracleClass(fqn, uri, near) {
    const outer = uri.fragment.split('$')[0];
    const sources = [];
    if (uri.scheme === 'file') {
      sources.push(uri.with({ path: `${uri.path.replace(/\/?$/, '/')}${outer.replace(/\./g, '/')}.java`, query: '', fragment: '' }));
    } else {
      const location = await vscode.commands.executeCommand(
        ORACLE_SOURCE_COMMAND, String(near || uri), `${outer}.x`, `${outer.split('.').pop()}.java`
      );
      if (location) sources.push(vscode.Uri.parse(location, true));
    }
    for (const source of sources) {
      const file = await this.file(source).catch(() => undefined);
      const info = file && file.classes.find((candidate) => candidate.fqn === fqn);
      if (info) return info;
    }
    const known = KNOWN_CLASSES.get(fqn);
    if (!known) return { ...emptyClass(fqn, uri), unreadable: true };
    const [typeParams, superType] = known;
    return { ...emptyClass(fqn, uri), builtIn: true, typeParams: typeParams.map((name) => ({ name })), supers: superType ? [parseType(superType)] : [] };
  }

  // The Java extension does not find the classes of a file that has unsaved changes.
  async unsavedClass(fqn) {
    for (const document of vscode.workspace.textDocuments) {
      if (document.languageId !== 'java' || !document.isDirty) continue;
      const file = await this.file(document.uri);
      const info = file && file.classes.find((candidate) => candidate.fqn === fqn);
      if (info) return info;
    }
    return undefined;
  }

  // The class that a name in a Java file stands for, at an offset in that file.
  classUsedAt(uri, offset, name) {
    return this.cached(this.locations, `${uri}#${offset}`, async () => {
      const document = await vscode.workspace.openTextDocument(uri);
      const locations = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', uri, document.positionAt(offset));
      const location = [].concat(locations || [])[0];
      if (!location) return undefined;
      const target = location.targetUri || location.uri;
      const range = location.targetSelectionRange || location.targetRange || location.range;
      const simple = this.simpleClass(target, range.start);
      if (simple) return simple;
      const file = await this.file(target);
      if (!file) return undefined;
      const simpleName = name.split('.').pop();
      const named = file.classes.filter((info) => info.name === simpleName);
      return named.find(({ position }) => position.line === range.start.line && position.character === range.start.character) || named[0];
    });
  }

  // A type that is written in a template, with qualified names.
  typeFromTemplate(text, near) {
    const key = `${near.fsPath}\n${text}`;
    if (!this.types.has(key)) {
      const raw = parseType(text);
      this.types.set(key, raw && { raw, env: new Map(), near });
    }
    return this.types.get(key);
  }

  display(type) {
    return formatType(type.raw, (raw) => {
      const variable = type.env.get(raw.name);
      return variable && this.display(variable);
    });
  }

  // The class of a qualified name in a template. The classes of java.lang need no package.
  async templateClass(name, near) {
    return await this.classNamed(name, near) || (name.includes('.') ? undefined : this.classNamed(`java.lang.${name}`, near));
  }

  // What a type is: { primitive }, { element } for an array, or { info, env } for a class.
  async resolve(type) {
    const { raw, uri, env, near } = type;
    if (raw.array > 0) return { element: { ...type, raw: { ...raw, array: raw.array - 1 } } };
    if (raw.name === '?') return raw.bound && raw.wildcard === 'extends' ? this.resolve({ ...type, raw: raw.bound }) : undefined;
    if (PRIMITIVES.has(raw.name)) return { primitive: raw.name };
    if (env.has(raw.name)) return env.get(raw.name) && this.resolve(env.get(raw.name));
    const info = uri
      ? await this.classUsedAt(uri, raw.offset, raw.name)
      : await this.templateClass(raw.name, near);
    if (!info) return undefined;
    const bindings = new Map();
    info.typeParams.forEach(({ name, bound }, index) => {
      const argument = raw.args[index];
      if (argument) bindings.set(name, { raw: argument, uri, env, near });
      else bindings.set(name, bound && { raw: bound, uri: info.uri, env: new Map() });
    });
    return { info, env: bindings };
  }

  // The class of a type, its superclasses, and its interfaces, up to one that FreeMarker knows.
  // `complete` is false if one of them was not found.
  async hierarchy(type) {
    const first = await this.resolve(type);
    if (!first || !first.info) return { first, classes: [], complete: false };
    const classes = [];
    const seen = new Set();
    let complete = true;
    let known;
    const queue = [first];
    while (queue.length) {
      const entry = queue.shift();
      const key = `${entry.info.fqn}`;
      if (seen.has(key) || key === 'java.lang.Object') continue;
      seen.add(key);
      classes.push(entry);
      if (!known && CATEGORIES.has(key)) {
        known = entry;
        break;
      }
      if (entry.info.unreadable) complete = false;
      const { uri } = entry.info;
      // The names in a built-in class are qualified, as those in a template.
      const supers = entry.info.supers.map((raw) => ({ raw, env: entry.env, ...(entry.info.builtIn ? { near: type.near || uri } : { uri }) }));
      if (entry.info.keyword === 'enum') supers.push({ raw: parseType('java.lang.Enum'), env: new Map(), near: entry.info.uri });
      for (const superType of supers) {
        const resolved = await this.resolve(superType);
        if (resolved && resolved.info) queue.push(resolved);
        else complete = false;
      }
    }
    return { first, classes, complete, known };
  }

  // What a template can do with a type, or undefined if it is not known:
  // - `category`: the kind of its built-ins, 'bean' for other objects, or 'opaque'
  // - `element`, `key`, and `value`: the types in a sequence or a hash
  // - `properties` and `methods` of a bean
  // - `complete`: whether these are all the members a template can use
  describe(type) {
    if (!this.descriptions.has(type)) {
      const descriptions = this.descriptions;
      descriptions.set(type, this.members(type).then((found) => {
        if (!found && !this.ready) descriptions.delete(type);
        return found;
      }, () => {
        descriptions.delete(type);
        return undefined;
      }));
    }
    return this.descriptions.get(type);
  }

  async members(type) {
    const { first, classes, complete, known } = await this.hierarchy(type);
    if (!first) return undefined;
    const nothing = { properties: new Map(), methods: [], complete: true };
    if (first.element) return { ...nothing, category: 'sequence', element: first.element };
    if (first.primitive) {
      const category = { boolean: 'boolean', char: 'string', void: 'opaque' }[first.primitive] || 'number';
      return { ...nothing, category };
    }
    const binding = (entry, index) => entry.info.typeParams[index] && entry.env.get(entry.info.typeParams[index].name);
    if (known) {
      const category = CATEGORIES.get(known.info.fqn);
      return {
        ...nothing,
        category,
        info: first.info,
        element: category === 'sequence' ? binding(known, 0) : undefined,
        key: category === 'hash' ? binding(known, 0) : undefined,
        value: category === 'hash' ? binding(known, 1) : undefined
      };
    }

    if (first.info.unreadable) return undefined;

    const properties = new Map();
    const methods = [];
    const signatures = new Set();
    let whole = complete;
    const addProperty = (name, property) => {
      if (!properties.has(name)) properties.set(name, { name, ...property });
    };
    const addMethod = (method) => {
      const signature = `${method.name}(${method.params.map(({ type: parameter }) => this.display(parameter)).join()})`;
      if (signatures.has(signature)) return;
      signatures.add(signature);
      methods.push(method);
      if (method.isStatic) return;
      const { raw } = method.type;
      const property = beanProperty(method.name, raw.array ? '[]' : raw.name);
      if (!property) return;
      if (method.params.length === 0) addProperty(property, method.source);
      // getX(int) is an indexed property, which FreeMarker may expose too.
      else if (!properties.has(property)) methods.indexed.add(property);
    };
    methods.indexed = new Set();
    for (const { info, env } of classes) {
      const typed = (raw, inner = env) => ({ raw, uri: info.uri, env: inner });
      for (const method of info.methods) {
        const inInterface = /interface$/.test(info.keyword);
        if (!method.type || !(method.isPublic || (inInterface && !method.isPrivate))) continue;
        // Objects do not inherit the static methods of an interface.
        if (inInterface && method.isStatic) continue;
        // The type variables of the method hide those of the class; what they stand for is not known.
        const inner = method.typeParams.length
          ? new Map([...env, ...method.typeParams.map(({ name }) => [name, undefined])])
          : env;
        const source = { type: typed(method.type, inner), uri: info.uri, position: method.position, owner: info.fqn, deprecated: method.deprecated };
        addMethod({
          ...source,
          name: method.name,
          isStatic: method.isStatic,
          params: method.params.map((parameter) => ({ ...parameter, type: typed(parameter.type, inner) })),
          source
        });
      }
      for (const component of info.components) {
        const source = { type: typed(component.type), uri: info.uri, position: component.position, owner: info.fqn };
        addProperty(component.name, source);
        addMethod({ ...source, name: component.name, params: [], source });
      }
      // The getters that Lombok generates.
      const onClass = info.annotations.some((name) => ['Data', 'Value', 'Getter'].includes(name));
      for (const field of info.fields) {
        const getter = field.annotations.find(({ name }) => name === 'Getter');
        if (field.isStatic || !field.type || !(onClass || getter)) continue;
        if (getter && /AccessLevel\s*\.\s*(?!PUBLIC\b)\w+|\(\s*(?:NONE|PRIVATE|PROTECTED|PACKAGE|MODULE)\b/.test(getter.text)) continue;
        const isBoolean = field.type.name === 'boolean' && !field.type.array;
        const base = isBoolean && /^is[A-Z]/.test(field.name) ? field.name.slice(2) : field.name;
        const getterName = `${isBoolean ? 'is' : 'get'}${base[0].toUpperCase()}${base.slice(1)}`;
        const source = { type: typed(field.type), uri: info.uri, position: field.position, owner: info.fqn, deprecated: field.deprecated };
        addMethod({ ...source, name: getterName, params: [], source });
      }
      // Lombok names the getters after these settings.
      if (info.annotations.includes('Accessors') || info.fields.some((field) => field.annotations.some(({ name }) => name === 'Accessors'))) {
        whole = false;
      }
    }
    // FreeMarker asks get(String) or get(Object) for names that are not a property.
    const generic = methods.find((method) => method.name === 'get' && method.params.length === 1
      && ['String', 'Object'].includes(this.display(method.params[0].type)));
    const iterable = classes.find(({ info }) => info.fqn === 'java.lang.Iterable');
    return {
      category: 'bean',
      info: first.info,
      properties,
      methods,
      element: iterable && binding(iterable, 0),
      complete: whole && !generic && this.ready,
      indexed: methods.indexed
    };
  }

  // Whether a template may use the name on an object of this description.
  hasMember(description, name) {
    return OBJECT_MEMBERS.has(name) || description.properties.has(name)
      || description.indexed.has(name) || description.methods.some((method) => method.name === name);
  }

  isObjectMember(name) {
    return OBJECT_MEMBERS.has(name);
  }

  signature(method) {
    const params = method.params.map((parameter) => {
      const type = this.display(parameter.type);
      return `${parameter.varargs ? type.replace(/\[\]$/, '...') : type} ${parameter.name}`;
    });
    return { label: `${method.name}(${params.join(', ')})`, params, returns: this.display(method.type) };
  }

  // The hover of the Java extension: { signature, documentation }, both Markdown.
  async hover({ uri, position }) {
    if (!position) return {};
    const hovers = await vscode.commands.executeCommand('vscode.executeHoverProvider', uri, position);
    const texts = (hovers || []).flatMap((hover) => hover.contents)
      .map((content) => (typeof content === 'string' ? content : content.value || ''))
      // The links to commands of the Java extension only work in its own hovers.
      .map((text) => text.replace(/^\[[^\]\n]*\]\(command:[^)\s]*(?:\s+"[^"]*")?\)[ \t]*$/gm, '')
        .replace(/\[([^\]\n]*)\]\(command:[^)\s]*(?:\s+"[^"]*")?\)/g, '$1').trim())
      .filter(Boolean);
    // Oracle puts the class, the signature, and the Javadoc into one text.
    const whole = texts.length === 1 && /^\*\*[^\n]*\*\*\s*```\w*\n([^]*?)\n```\s*([^]*)$/.exec(texts[0]);
    if (whole) return { signature: `\`\`\`java\n${whole[1]}\n\`\`\``, documentation: whole[2].trim() || undefined };
    return {
      signature: texts.find((text) => text.startsWith('```')),
      documentation: texts.filter((text) => !text.startsWith('```') && !/^Source: /.test(text)).join('\n\n') || undefined
    };
  }

  // Classes for a part of a qualified or simple name, as { fqn, name, container, inProject }.
  async searchClasses(typed) {
    if (!typed) return [];
    // A name that ends with a dot finds nothing, a pattern does.
    const symbols = await vscode.commands.executeCommand('vscode.executeWorkspaceSymbolProvider', typed.endsWith('.') ? `${typed}*` : typed) || [];
    const { Class, Enum, Interface } = vscode.SymbolKind;
    const found = new Map();
    for (const { name, containerName, kind, location } of symbols) {
      if (![Class, Enum, Interface].includes(kind) || !isJavaFile(location.uri)) continue;
      const fqn = containerName && !name.startsWith(`${containerName}.`) ? `${containerName}.${name}` : name;
      found.set(fqn, { fqn, name: fqn.slice(fqn.lastIndexOf('.') + 1), container: fqn.slice(0, Math.max(0, fqn.lastIndexOf('.'))), inProject: !['jdt', 'jar', 'nbjrt'].includes(location.uri.scheme) });
    }
    // A part of a package name also matches inside of other packages.
    const inPackage = [...found.values()].filter(({ fqn }) => typed.includes('.') && fqn.startsWith(typed.slice(0, typed.lastIndexOf('.') + 1)));
    return inPackage.length ? inPackage : [...found.values()];
  }
}

module.exports = { JavaModel };
