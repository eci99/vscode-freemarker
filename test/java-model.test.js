const assert = require('assert');
const Module = require('module');
const { createFakeJava, createFakeOracle } = require('./fake-java');

class Position {
  constructor(line, character) {
    this.line = line;
    this.character = character;
  }
}

class Range {
  constructor(start, end) {
    this.start = start;
    this.end = end;
  }
}

class Document {
  constructor(uri, text) {
    this.uri = uri;
    this.text = text;
  }

  getText() {
    return this.text;
  }

  offsetAt({ line, character }) {
    return this.text.split('\n').slice(0, line).reduce((offset, { length }) => offset + length + 1, 0) + character;
  }

  positionAt(offset) {
    const lines = this.text.slice(0, offset).split('\n');
    return new Position(lines.length - 1, lines[lines.length - 1].length);
  }
}

const java = createFakeJava({ Position, Range, Document });
let failing = false;
let extension;
const vscode = {
  SymbolKind: java.SymbolKind,
  extensions: { getExtension: () => extension },
  commands: { executeCommand: async (...args) => {
    if (failing) throw new Error('The Java server has stopped.');
    return java.executeCommand(...args);
  } },
  workspace: { textDocuments: [], openTextDocument: async (uri) => java.open(uri) }
};
const originalLoad = Module._load;
Module._load = (request, ...rest) => (request === 'vscode' ? vscode : originalLoad(request, ...rest));
const { JavaModel } = require('../java-model');
Module._load = originalLoad;

const template = { scheme: 'file', path: '/virtual/work/a.ftl', fsPath: '/virtual/work/a.ftl' };
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

async function run() {
  let changes = 0;
  let ready;
  extension = { id: 'redhat.java', activate: async () => ({ serverReady: () => new Promise((resolve) => { ready = resolve; }) }) };
  const model = new JavaModel(() => { changes += 1; });
  const describe = (text) => model.describe(model.typeFromTemplate(text, template));
  const properties = ({ properties: found }) => [...found.values()].map(({ name, type }) => `${name}: ${model.display(type)}`);
  const methods = ({ methods: found }) => found.map((method) => {
    const { label, returns } = model.signature(method);
    return `${label}: ${returns}`;
  });

  // Until the Java extension has read the project, nothing counts as missing.
  model.start();
  await settled();
  assert.strictEqual(model.ready, false);
  assert.strictEqual((await describe('com.example.User')).complete, false);
  ready(true);
  await settled();
  assert.strictEqual(model.ready, true);
  clearTimeout(model.timer);

  const user = await describe('com.example.User');
  assert.strictEqual(user.category, 'bean');
  assert.deepStrictEqual(properties(user), [
    'name: String', 'address: Address', 'active: boolean', 'orders: List<Order>', 'addresses: Map<String, Address>',
    'page: Page<Order>', 'recent: Order[]', 'settings: Settings', 'kind: Kind', 'missing: Missing', 'id: Long'
  ]);
  assert(methods(user).includes('getOrders(int limit): List<Order>'));
  assert(methods(user).includes('print(): String'), 'interface methods are public');
  assert(!methods(user).some((method) => method.startsWith('hidden')));
  assert.strictEqual(user.complete, true);
  assert.strictEqual(model.hasMember(user, 'toString'), true);
  assert.strictEqual(model.hasMember(user, 'locked'), false, 'isX() of a Boolean is no property');

  // Type variables stand for what the type that is used says.
  assert.strictEqual(model.display(user.properties.get('id').type), 'Long');
  const page = await model.describe(user.properties.get('page').type);
  assert.deepStrictEqual(methods(page), ['getContent(): List<Order>', 'first(): Order']);
  const content = await model.describe(page.properties.get('content').type);
  assert.strictEqual(content.category, 'sequence');
  assert.strictEqual(model.display(content.element), 'Order');

  // Records and Lombok.
  const address = await describe('com.example.Address');
  assert.deepStrictEqual(properties(address), ['street: String', 'city: String']);
  assert.deepStrictEqual(methods(address), ['oneLine(): String', 'street(): String', 'city(): String']);
  const order = await describe('com.example.Order');
  assert.deepStrictEqual(properties(order), ['total: BigDecimal', 'paid: boolean', 'shipTo: Address']);
  assert.deepStrictEqual(methods(order), ['getTotal(): BigDecimal', 'isPaid(): boolean', 'getShipTo(): Address']);

  // What FreeMarker converts has no Java members.
  const map = await describe('java.util.Map<java.lang.String, com.example.Order>');
  assert.deepStrictEqual([map.category, model.display(map.key), model.display(map.value)], ['hash', 'String', 'Order']);
  for (const [type, category] of [['java.lang.String', 'string'], ['String', 'string'], ['int', 'number'], ['java.math.BigDecimal', 'number'], ['boolean', 'boolean'], ['com.example.Order[]', 'sequence']]) {
    assert.strictEqual((await describe(type)).category, category, type);
  }
  assert(methods(await describe('com.example.Kind')).includes('name(): String'));

  // Members that are not known make the answer incomplete.
  assert.strictEqual((await describe('com.example.Settings')).complete, false);
  assert.strictEqual((await describe('com.example.Broken')).complete, false);
  assert.strictEqual(await describe('com.example.Nope'), undefined);

  assert.deepStrictEqual((await model.searchClasses('com.example.base.')).map(({ fqn }) => fqn), ['com.example.base.Entity']);
  assert.deepStrictEqual(await model.hover(user.properties.get('name')), {
    signature: '```java\npublic String getName() { return name; }\n```',
    documentation: 'The Javadoc with a link.'
  });

  // Everything is asked once, until a Java file changes.
  const asked = java.calls.length;
  await describe('com.example.User');
  assert.strictEqual(java.calls.length, asked);
  const userFile = '/virtual/work/src/com/example/User.java';
  java.files.set(userFile, java.files.get(userFile).replace('getName', 'getFullName'));
  model.changed();
  assert((await describe('com.example.User')).properties.has('fullName'));
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.strictEqual(changes, 1);

  // The Java extension does not find a class while its file has unsaved changes.
  java.unsaved.add(userFile);
  model.clear();
  assert.strictEqual(await model.templateClass('com.example.User', template), undefined);
  model.clear();
  vscode.workspace.textDocuments.push({ languageId: 'java', isDirty: true, uri: java.uriOf(userFile) });
  assert.strictEqual((await model.templateClass('com.example.User', template)).fqn, 'com.example.User');
  vscode.workspace.textDocuments.pop();
  java.unsaved.clear();

  // A failure is no answer, and is not remembered.
  model.clear();
  failing = true;
  assert.strictEqual(await describe('com.example.User'), undefined);
  await assert.rejects(model.templateClass('com.example.User', template), 'a failure does not mean that the class is missing');
  failing = false;
  assert((await describe('com.example.User')).properties.has('fullName'));
  model.dispose();

  // Without the Java extension, nothing is missing.
  extension = undefined;
  const without = new JavaModel();
  without.start();
  assert.strictEqual(without.state, 'unknown');
  assert.strictEqual(without.ready, false);
  without.dispose();

  await oracle();
  console.log('Java model tests passed.');
}

async function oracle() {
  const fake = createFakeOracle({ Position, Range, Document });
  Object.assign(vscode, {
    Uri: { parse: fake.parse },
    commands: { executeCommand: fake.executeCommand, getCommands: fake.getCommands },
    workspace: { textDocuments: [], openTextDocument: fake.openTextDocument, findFiles: fake.findFiles }
  });

  // Red Hat's extension is asked if both are installed.
  const asked = [];
  vscode.extensions.getExtension = (id) => ({ id, activate: async () => { asked.push(id); } });
  const both = new JavaModel();
  both.start();
  await both.started;
  assert.deepStrictEqual(asked, ['redhat.java']);
  both.dispose();

  vscode.extensions.getExtension = (id) => (id === 'oracle.oracle-java' ? { id: 'Oracle.oracle-java', activate: async () => ({ version: '1.0' }) } : undefined);
  const model = new JavaModel();
  model.pollInterval = 1;
  const describe = (text) => model.describe(model.typeFromTemplate(text, template));
  const pause = () => new Promise((resolve) => setTimeout(resolve, 15));

  // It is ready once its server runs and finds a class of the project.
  model.start();
  await pause();
  assert.strictEqual(model.ready, false);
  fake.state.serverRuns = true;
  await pause();
  assert.strictEqual(model.ready, false);
  fake.state.indexed = true;
  await model.started;
  assert.strictEqual(model.ready, true);

  const user = await describe('com.example.User');
  assert.strictEqual(user.info.fqn, 'com.example.User');
  assert.strictEqual(user.info.uri.toString(), '/virtual/work/src/com/example/User.java');
  assert(user.properties.has('address'));
  assert(user.properties.has('id'), 'the superclass is in another package');
  assert.strictEqual((await model.describe(user.properties.get('name').type)).category, 'string');
  const hover = await model.hover(user.properties.get('name'));
  assert.deepStrictEqual(hover, {
    signature: '```java\npublic String getName() { return name; }\n```', documentation: 'The Javadoc.'
  });

  // The class of a library with sources, and one of the JDK without.
  const map = await describe('java.util.Map<String, com.example.Address>');
  assert.strictEqual(map.category, 'hash');
  assert.strictEqual(map.info.position.line, 2);
  assert.strictEqual(model.display(map.value), 'Address');
  const list = await describe('java.util.List<com.example.Order>');
  assert.strictEqual(list.category, 'sequence');
  assert.strictEqual(list.info.position, undefined);
  assert.strictEqual((await model.describe(list.element)).info.fqn, 'com.example.Order');

  // A class without sources exists, but its members and nested classes are not known.
  assert.strictEqual((await model.templateClass('org.lib.Box', template)).unreadable, true);
  assert.strictEqual((await model.templateClass('org.lib.Box.Item', template)).unreadable, true);
  assert.strictEqual(await describe('org.lib.Box'), undefined);
  assert.deepStrictEqual(await model.hover(await model.templateClass('org.lib.Box', template)), {});
  assert.strictEqual(await model.templateClass('User', template), undefined, 'the package is missing');
  assert.strictEqual(await model.templateClass('com.example.Nope', template), undefined);
  assert.strictEqual(await model.templateClass('com.example.User.Nope', template), undefined);

  assert.deepStrictEqual(await model.classesForVariable('orders'), { classes: ['com.example.Order'], plural: true });
  assert.strictEqual((await model.searchClasses('org.lib.')).find(({ name }) => name === 'Box').inProject, false);
  model.dispose();
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
