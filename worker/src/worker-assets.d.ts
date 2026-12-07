// Wrangler treats *.bin as bundled data, not a public directory or an external request.
declare module '*.bin' {
  const content: ArrayBuffer;
  export default content;
}
