Screenshot any URL at 1920 x 1080. One line:

source ~/.nvm/nvm.sh && nvm use 20 >/dev/null && node /path/to/fahsai-build/wt-dashboard/stage/capture/shot.mjs "<url or local .html path>" /absolute/out.png

Options: width and height after the output path, as two arguments (`... out.png 1280 720`);
`--engine chromium` for Chromium instead of WebKit (the default, Safari's engine);
`--font arial` (or verdana, tahoma, arial+3) to force another sans font on a page that uses a `--sans` variable, as the stage does;
`--key d` presses a key before the picture (repeatable: `--key ArrowRight --key d`);
`--wait-ms 1000` extra settle time; `--full` whole page; `--ready-ms 15000` longer wait for the ready flag.

It waits for document.body.dataset.ready === "1" when the page uses that flag. If the flag never
arrives it prints a warning and still takes the picture. Console errors, page errors and failed
requests are printed to stderr. A bare file path is opened as file://; fetch() of JSON does not
work from file://, so serve the stage over http (stage/serve.mjs) for real pictures.

WebKit 27.2 and the Chromium 161 headless shell are installed (Playwright 1.66.1). About 3 s per picture.
