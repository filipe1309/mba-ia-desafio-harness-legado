import assert from 'node:assert/strict'
import test from 'node:test'

import { getErrorMessage } from '../src/utils/error-message.ts'

test('getErrorMessage handles Error, string messages, and objects without a string message', () => {
  assert.equal(getErrorMessage(new Error('Falha específica')), 'Falha específica')
  assert.equal(getErrorMessage({ message: 'Falha serializada' }), 'Falha serializada')
  assert.equal(getErrorMessage({ message: 42 }), 'Erro inesperado')
  assert.equal(getErrorMessage({}), 'Erro inesperado')
})
