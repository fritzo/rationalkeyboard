# The Rational Keyboard

A browser app to demonstrate harmony in just intonation.
https://fritzo.org/keys

The Rational Keyboard is a browser app to play with harmony on the rational number line.
Imagine a piano with infinitely many keys,
[one for each rational number](https://en.wikipedia.org/wiki/Just_intonation),
and the keys move around and resize based on
[what sounds good](https://en.wikipedia.org/wiki/Consonance_and_dissonance),
using some
[really cool math](https://www.google.com/search?q=arnold+tongues).

Audio is synthesized in real time using the
[Web Audio API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API)
([AudioWorklet](https://developer.mozilla.org/en-US/docs/Web/API/AudioWorklet)),
and the interactive visualizations use a
[2D HTML5 Canvas](https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API)
with Pointer Events for mouse, touch, and multi-touch play.
Check out the source at [github](https://github.com/fritzo/rationalkeyboard).

## Running locally

Browsers restrict AudioWorklets on `file://` URLs, so serve `keys/` over
`localhost`:

```sh
./serve        # opens on http://localhost:8000 (or: ./serve 8080)
```

Open `http://localhost:8000/` to play, or `http://localhost:8000/#test` to run
the in-browser unit tests.
