// One email pattern for everything that finds or redacts addresses.
// The lookbehind keeps matching linear on long runs of local-part characters (minified files, base64).
const SOURCE = '(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\\.)+[A-Za-z]{2,}';
export const emailRegex = () => new RegExp(SOURCE, 'g');
