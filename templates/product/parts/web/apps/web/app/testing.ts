import "global-jsdom/register";

// Import this file first in each test of a component: it gives Node a browser page.
// The FormData of Node cannot read a form of that page.
globalThis.FormData = window.FormData;
