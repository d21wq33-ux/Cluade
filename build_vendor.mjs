// 공개 라이브러리를 외부 접속 없이 쓰도록 web/vendor의 스크립트 파일로 만든다.
// 사용법: node build_vendor.mjs <node_modules 경로>
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
const mod = process.argv[2], out = path.join(import.meta.dirname, 'web/vendor');
const read = p => fs.readFileSync(path.join(mod, p));
const write = (name, text) => fs.writeFileSync(path.join(out, name), text);
const asset = (key, text) => `(self.ASSETS ??= {}).${key} = ${JSON.stringify(text)};\n`;
write('pdf.js', read('pdfjs-dist/build/pdf.min.js'));
write('tesseract.js', read('tesseract.js/dist/tesseract.min.js'));
write('pdf-worker.js', asset('pdfWorker', read('pdfjs-dist/build/pdf.worker.min.js').toString()));
write('ocr-worker.js', asset('ocrWorker',
  read('tesseract.js-core/tesseract-core-simd-lstm.wasm.js') + '\n;' + read('tesseract.js/dist/worker.min.js')));
write('ocr-eng.js', asset('ocrEng',
  zlib.gunzipSync(read('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz')).toString('base64')));
