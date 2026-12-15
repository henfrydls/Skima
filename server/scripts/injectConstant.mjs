/**
 * Replace the quoted sentinel in source code with the value as a JavaScript string
 * literal. JSON.stringify escapes quotes, backslashes and line breaks, and the
 * replacer function keeps $&, $' and the like in the value as they are (#198).
 */
export function injectConstant(source, sentinel, value) {
  return source.replace(`'${sentinel}'`, () => JSON.stringify(String(value)));
}
