import { describe, it, expect, afterEach } from 'vitest'
import { isEditableTarget } from './editableTarget'

afterEach(() => { document.body.innerHTML = '' })

function mount(html: string): Element {
  document.body.innerHTML = html
  return document.body.querySelector('#t')!
}

describe('isEditableTarget', () => {
  it.each([
    ['an input', '<input id="t">'],
    ['a textarea', '<textarea id="t"></textarea>'],
    ['a contenteditable element', '<div id="t" contenteditable="true"></div>'],
    ['a role=textbox element', '<div id="t" role="textbox"></div>'],
    ['Monaco\'s edit context, which is none of the above', '<div class="monaco-editor"><div id="t" class="native-edit-context"></div></div>'],
    ['anything inside a Monaco editor', '<div class="monaco-editor"><span id="t"></span></div>'],
  ])('is true for %s', (_n, html) => {
    expect(isEditableTarget(mount(html))).toBe(true)
  })

  it('is false for a button and for a non-editable div', () => {
    expect(isEditableTarget(mount('<button id="t"></button>'))).toBe(false)
    expect(isEditableTarget(mount('<div id="t" contenteditable="false"></div>'))).toBe(false)
  })
})
