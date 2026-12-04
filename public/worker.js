import {search} from './optimizer.js';
self.onmessage = event => self.postMessage(search(event.data));
