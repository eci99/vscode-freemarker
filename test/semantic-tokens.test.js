const assert = require('assert');
const { semanticTokens } = require('../semantic-tokens');

const describe = (source, options) => semanticTokens(source, options).map((token) =>
  `${source.slice(token.offset, token.offset + token.length)}@${token.offset}:${token.type}${token.local ? '.local' : ''}`
);

assert.deepStrictEqual(describe('<#assign title = "Home">${title} ${other} ${"title"}'), [
  'title@9:variable',
  'title@26:variable'
]);
assert.deepStrictEqual(
  describe('<#macro card title size=1><#local label = title + size>${label} ${title?upper_case} ${page.title}</#macro>${title}${label}'),
  [
    'card@8:macro',
    'title@13:variable.local',
    'size@19:variable.local',
    'label@34:variable.local',
    'title@42:variable.local',
    'size@50:variable.local',
    'label@57:variable.local',
    'title@66:variable.local'
  ]
);
assert.deepStrictEqual(describe('<#function sum a b...><#return a + b[0] + sum(a, b)></#function>'), [
  'sum@11:function',
  'a@15:variable.local',
  'b@17:variable.local',
  'a@31:variable.local',
  'b@35:variable.local',
  'sum@42:function',
  'a@46:variable.local',
  'b@49:variable.local'
]);
assert.deepStrictEqual(describe('<#assign n = 3><#list 1..n as i>${i}<#if i gt n>${n}</#if></#list>'), [
  'n@9:variable',
  'n@25:variable',
  'i@30:variable.local',
  'i@34:variable.local',
  'i@41:variable.local',
  'n@46:variable',
  'n@50:variable'
]);
assert.deepStrictEqual(describe('<#assign a = 1 b = a == 2><@box title=a size=b.c>${a}</@box>'), [
  'a@9:variable',
  'b@15:variable',
  'a@19:variable',
  'box@28:macro',
  'title@32:parameter',
  'a@38:variable',
  'size@40:parameter',
  'b@45:variable',
  'a@51:variable',
  'box@56:macro'
]);
assert.deepStrictEqual(describe('<#global g = 1><#assign text>body</#assign><#import "a.ftl" as lib>${g}${text}${lib.x}'), [
  'g@9:variable',
  'text@24:variable',
  'lib@63:namespace',
  'g@69:variable',
  'text@73:variable',
  'lib@80:namespace'
]);
assert.deepStrictEqual(
  describe('<#import "a.ftl" as lib><@lib.card title=lib.name>${lib.total(1)} ${data.total(1)} ${other(1)}</@lib.card><@plain />'),
  [
    'lib@20:namespace',
    'lib@26:namespace',
    'card@30:macro',
    'title@35:parameter',
    'lib@41:namespace',
    'lib@52:namespace',
    'total@56:function',
    'lib@97:namespace',
    'card@101:macro',
    'plain@108:macro'
  ]
);
assert.deepStrictEqual(
  describe('${shared(1)} ${ns.f()} <@ns.m />', { functions: ['shared'], namespaces: ['ns'] }),
  ['shared@2:function', 'ns@15:namespace', 'f@18:function', 'ns@25:namespace', 'm@28:macro']
);
assert.deepStrictEqual(describe('${shared} ${unknown}', { variables: ['shared'] }), ['shared@2:variable']);
assert.deepStrictEqual(describe('<p title="a">${x</p>'), []);

// Interpolations in strings
assert.deepStrictEqual(describe('<#assign p = 1><@m t="x ${p}" /> ${"in ${p}"}'), [
  'p@9:variable',
  'm@17:macro',
  't@19:parameter',
  'p@26:variable',
  'p@41:variable'
]);
assert.deepStrictEqual(describe('${r"${p}"}', { variables: ['p'] }), []);

// <@macro ; a, b> declares loop variables for the nested content, up to </@macro> or </@>.
assert.deepStrictEqual(
  describe('<@repeat count=4 ; c, halfc, last>${c}. ${halfc}<#if last>!</#if></@repeat>${c}<@m ; a>${a}</@>${a}', { reportUnknown: true }),
  [
    'repeat@2:macro',
    'count@9:parameter',
    'c@19:variable.local',
    'halfc@22:variable.local',
    'last@29:variable.local',
    'c@36:variable.local',
    'halfc@42:variable.local',
    'last@53:variable.local',
    'repeat@68:macro',
    'c@77:unknown',
    'm@81:macro',
    'a@85:variable.local',
    'a@89:variable.local',
    'a@97:unknown'
  ]
);
// The arguments before the semicolon cannot use the loop variables.
assert.deepStrictEqual(describe('<@m x=a ; a/>', { reportUnknown: true }), ['m@2:macro', 'x@4:parameter', 'a@6:unknown', 'a@10:variable.local']);

console.log('Semantic token tests passed.');

// Unclosed comments, tags, and interpolations are not scanned to the end again for each.
for (const unit of ['<#--', '<#--(', '<#(', '${', '<#a "${">']) {
  const start = Date.now();
  semanticTokens(unit.repeat(100000), { reportUnknown: true });
  assert(Date.now() - start < 2000, unit);
}
