const assert = require('node:assert/strict');
global.document = { createElement: () => ({ getContext: () => ({
  measureText: text => ({ width: text.length * 6 })
}) }) };
const label = require('../ui/label.js').LabelLayout;
for (const render of [label.buildLabelSvg, label.buildLabelHtml]) {
  // Compare only the graphics following the address text.
  const stencil = (from, to) => render({index: from}, {index: to}).split('</text>').pop();
  for (const to of ['190000', '012345', '']) {
    assert.ok(stencil('101000', to) === stencil(to, to), `Wrong stencil for ${to}`);
    assert.ok(stencil('101000', to) !== stencil('101000', '101000'));
  }
}
console.log('Stencil OK: SVG and print HTML');
