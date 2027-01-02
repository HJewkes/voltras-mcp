const path = require('node:path');
const titanConfig = require('@titan-design/react-ui/tailwind.config.js');

const titanDir = path.dirname(require.resolve('@titan-design/react-ui/tailwind.config.js'));

/** @type {import('tailwindcss').Config} */
module.exports = {
  presets: [titanConfig],
  darkMode: 'class',
  theme: {
    extend: {
      // Titan's own setting is a variable and a fallback. React Native takes one plain name, so
      // on a phone that would be no font at all. test/titan-text.test.tsx holds these to titan.
      fontFamily: {
        sans: ['Inter'],
        body: ['Nunito Sans'],
        heading: ['Space Grotesk'],
        mono: ['JetBrains Mono'],
      },
    },
  },
  content: [
    path.join(__dirname, 'src/**/*.{ts,tsx}'),
    path.join(__dirname, 'screens/**/*.{ts,tsx}'),
    path.join(__dirname, '../src/ui/**/*.{ts,tsx}'),
    // A few shared screens are still made of the dashboard's own parts.
    path.join(__dirname, '../src/dashboard/spa/**/*.{ts,tsx}'),
    path.join(titanDir, 'src/**/*.{ts,tsx}'),
    `!${path.join(titanDir, 'src/**/*.{stories,test}.{ts,tsx}')}`,
  ],
};
