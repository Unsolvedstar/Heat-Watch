// Counts the seconds for the dashboard. Browsers slow down the timers of a page that nobody sees, but not those of a worker.
'use strict';
setInterval(() => postMessage(null), 1000);
