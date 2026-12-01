import js from '@eslint/js'
import { defineConfig } from 'eslint/config'
import tseslint from 'typescript-eslint'

export default defineConfig({
  files: ['api/**/*.{ts,tsx,mts,cts}', 'web/**/*.{ts,tsx,mts,cts}'],
  extends: [js.configs.recommended, tseslint.configs.recommended],
  rules: {
    'no-undef': 'off',
    '@typescript-eslint/no-explicit-any': 'error',
    '@typescript-eslint/no-unused-vars': [
      'error',
      {
        args: 'all',
        caughtErrors: 'all',
        vars: 'all',
      },
    ],
  },
})
