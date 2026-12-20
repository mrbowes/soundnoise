// A steady ~20ms tick from a Web Worker. Worker timers are not throttled the way
// main-thread timers are when the tab is in the background, so the scheduler keeps going.

const workerSrc = `
  let id = null;
  onmessage = (e) => {
    if (e.data === 'start' && id === null) id = setInterval(() => postMessage(0), 20);
    if (e.data === 'stop') { clearInterval(id); id = null; }
  };
`;

export function startTicker(fn) {
  const url = URL.createObjectURL(new Blob([workerSrc], { type: 'text/javascript' }));
  const worker = new Worker(url);
  worker.onmessage = fn;
  worker.postMessage('start');
  return () => worker.postMessage('stop');
}
