# Models and licences

The server turns recordings and sheet music into MusicXML with models that other people made. This guide lists the address, the size and the fingerprint of each model, and the licence that applies to each model and to the programs that run it. It is documentation about licences and is not legal advice: the licence texts are the source.

> **The model that separates the voice.** Recordings are separated with SCNet small. The author of SCNet states that the weights are under the MIT licence. The model was trained on MUSDB18-HQ, which is offered "for educational purposes only"; whether those terms reach a trained model is not settled ([fortissimo issue 52](https://github.com/claudiamatosa/fortissimo/issues/52)). The code stays under the AGPL-3.0. The entry on [SCNet](#scnet) has the sources.

## Credits

Under the homr app permission and the licence of the weights, these two lines go in every application that includes homr-web or the weights, for example on an About page. If you build an application that only calls this server, we ask you to show them there as well:

> Uses homr (https://github.com/liebharc/homr), licensed under AGPL-3.0

> homr model weights by the homr contributors, https://github.com/liebharc/homr, licensed under CC BY-SA 4.0

The first line is the notice that the homr app permission requires, and it goes into the documentation of a combination that has no user interface. The second is the credit that the licence of the weights requires. The server has no user interface, so both lines are here, in the documentation.

## The models

The server downloads each model once, from an address that names one exact version, checks the size and the SHA-256 fingerprint, and stores it in `MODELS_DIR`. A model that does not match is not used. Nothing else is downloaded.

### Recordings

| Model                | Use                                                                 | Address                                                                                                                 | Size in bytes | SHA-256                                                            |
| -------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------ |
| SCNet small, as ONNX | Separates the voice from the music, which leaves the backing track. | https://huggingface.co/audiojs/scnet/resolve/e71bcdb42bce1d62b7fae25ba90fcbcf90f73f46/scnet.int8.onnx                   | 12,900,277    | `98228931494151762a1c4ab1ec7899a894b1f81fd4a509921a9d2f9bacc50845` |
| Beat This!, as ONNX  | Detects the beats and the first beat of each bar.                   | https://huggingface.co/openmirlab/beat-this-onnx/resolve/1677583e5382330c61ea206c5b84a1460f5cbe0a/beat_this_final0.onnx | 83,164,295    | `44405c59fe2448e89bada9b2aba865268f510a4e7643cec91023fdf92497981d` |

Basic Pitch detects the notes of the melody. The model of Basic Pitch comes in the npm package `@spotify/basic-pitch` 1.0.1, so it is part of the image and is not downloaded.

### Sheet music

The six models of homr, as converted to ONNX and published unchanged at the page `hyperraccoon/homr-web` on Hugging Face, at commit `f1b4bc68b55fa54fe77350e5560dc3c2c7109850`.

| Model          | Use                                                     | Address                                                                                                                                                               | Size in bytes | SHA-256                                                            |
| -------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------ |
| segmentation   | Detects staff lines, notes and other symbols on a page. | https://huggingface.co/hyperraccoon/homr-web/resolve/f1b4bc68b55fa54fe77350e5560dc3c2c7109850/segnet_308-3296ccd40960f90ca6ab9c035cca945675d30a0f.onnx                | 57,311,361    | `6ed36640db4ef5d223098b6d5efe4eda97c66b24a2c72faab8a018c749003a8d` |
| encoder        | Reads the picture of one staff.                         | https://huggingface.co/hyperraccoon/homr-web/resolve/f1b4bc68b55fa54fe77350e5560dc3c2c7109850/encoder_pytorch_model_617-b37c78a93962ecd3b4d64c17c1e4e9452e695497.onnx | 52,827,838    | `5d3e126bf82659119f043d02e175049fb6caee258d10722655baa2e5dbbc0101` |
| decoder        | Writes the music of that staff, one token at a time.    | https://huggingface.co/hyperraccoon/homr-web/resolve/f1b4bc68b55fa54fe77350e5560dc3c2c7109850/decoder_pytorch_model_617-b37c78a93962ecd3b4d64c17c1e4e9452e695497.onnx | 47,357,593    | `a9ec701ded132e720807b1d0910bc6ee0677cba1c2807a4d4c82cdf5ba48c691` |
| staffRelations | Works out which staves belong together.                 | https://huggingface.co/hyperraccoon/homr-web/resolve/f1b4bc68b55fa54fe77350e5560dc3c2c7109850/staff_relations_pdmx2-cc40992a36690003f7ed2bebe197016f19242fa6.onnx     | 1,573,197     | `893336b40287303b335b3c9ff9c678316e6f00d95e87973fe12cd0e4d0b2a582` |
| staffPieces    | Joins pieces of one staff that were found apart.        | https://huggingface.co/hyperraccoon/homr-web/resolve/f1b4bc68b55fa54fe77350e5560dc3c2c7109850/staff_pieces_h1-165e413e0edb2d8d2486e2bface8f345e6641ec9.onnx           | 1,378,747     | `24c77f647cb0f8f01480089c2f43648c7aead76e75d0ab26667445f3e2fd3f65` |
| numbers        | Reads numbers on the page, such as the 3 of a triplet.  | https://huggingface.co/hyperraccoon/homr-web/resolve/f1b4bc68b55fa54fe77350e5560dc3c2c7109850/numbers_v1.onnx                                                         | 14,226,192    | `9631b7de3c1300f1388d1580d1ed455a9bf19bf4c65be68c16da93ee5b4f8f48` |

The words above the music of scans and pictures are read by Tesseract.js 7.0.0 with the English data of the package `@tesseract.js-data/eng` 1.0.0 (the file `4.0.0_best_int/eng.traineddata.gz`). Both come in the image and are not downloaded.

The recording models add up to 96,064,572 bytes (96 MB) and the sheet music models to 174,674,928 bytes (175 MB): 271 MB in all.

## Licences

### This server

fortissimo-api is licensed under the GNU Affero General Public License, version 3 only (AGPL-3.0-only). The text is in the file `LICENSE` of the repository.

If you run the server unchanged, no condition of the licence applies to that. If you give copies to other people, such as a built image, sections 4 to 6 apply: the licence and the source go with the copies. If you change the server and people use your changed version over a network, section 13 requires you to offer them the source code of your changed version, prominently and at no charge. This is a summary, not legal advice: the licence text is what counts, and it is in the file `LICENSE`.

### homr

The reading of sheet music is a port of [homr](https://github.com/liebharc/homr) to JavaScript, in the library [homr-web](https://github.com/claudiamatosa/homr-web). The code of homr-web is licensed under AGPL-3.0 with the homr app permission, which is the licence of the `homr/` folder of homr. With the permission, an application that only calls the library can keep another licence, if it shows the notice of the [Credits](#credits) and the source of the library, with every change you made to it, stays available. Section 3 of the permission (`LICENSE_EXCEPTION.md` in homr-web) reads:

> AGPL section 13 still applies to the homr Library. If you change it and users interact with it over a network, you must offer them the Corresponding Source of your changed homr Library. That Corresponding Source does not include the Independent Modules.

The weights of the models (the six files above) are licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/legalcode), unchanged from homr, and must be credited with this line:

> homr model weights by the homr contributors, https://github.com/liebharc/homr, licensed under CC BY-SA 4.0

The page of the models on Hugging Face has the same licence (`cc-by-sa-4.0`), and the files there are marked as unchanged copies of the models of homr. The authors of homr write how they read the licence (`LICENSE_WEIGHTS.md`):

> Shipping the unchanged weights inside an app doesn't make the app adapted material. The app may keep its own license.

The training data and the starting weights of homr are under separate terms. Read the [licence FAQ of homr](https://github.com/liebharc/homr/blob/main/LICENSE_FAQ.md#model-weights) before you use the server commercially.

### Basic Pitch

The code and the model of Basic Pitch are licensed under the Apache License 2.0, as given in the package `@spotify/basic-pitch` (`license` in `package.json`, and the file `LICENSE`). In the file `README.md` of the package, the copyright is Spotify AB, 2022.

### SCNet

SCNet is described in "SCNet: Sparse Compression Network for Music Source Separation" (Tong and others, ICASSP 2024, [arXiv:2401.13276](https://arxiv.org/abs/2401.13276)). The code, at https://github.com/starrytong/SCNet, is licensed under the MIT licence.

The file that the server downloads, at the pinned address (`audiojs/scnet`), is the SCNet small checkpoint of the author of SCNet, exported to ONNX with most weights stored as int8. The page of the file, https://huggingface.co/audiojs/scnet/tree/e71bcdb42bce1d62b7fae25ba90fcbcf90f73f46, gives the licence as MIT, Copyright (c) 2024 starrytong, and names the checkpoint it was made from: `scnet_checkpoint_musdb18.ckpt` of release v.1.0.6 of [Music-Source-Separation-Training](https://github.com/ZFTurbo/Music-Source-Separation-Training), where the list of models names it "SCNet Small (by starrytong)".

In issue 35 of the repository of SCNet, [the author wrote on 17 July 2026](https://github.com/starrytong/SCNet/issues/35#issuecomment-4999873539):

> I confirm that the released SCNet and SCNet-large pretrained weights are distributed under the MIT License, consistent with the source code. You are welcome to redistribute the original checkpoints and format-converted versions, including ONNX exports, as part of your MIT-licensed tool, with appropriate attribution.

The model was trained on MUSDB18-HQ. The licence on the MUSDB18-HQ page on Zenodo, https://zenodo.org/records/3338373, reads:

> MUSDBHQ: is provided for educational purposes only and the material contained in them should not be used for any commercial purpose without the express permission of the copyright holders

Whether those terms reach a model trained on the data is not settled. If you run the server, you decide for yourself whether your use fits these terms.

The program that runs the model, the package `@audio/neural-separate` 0.7.1, is licensed under the MIT licence, as are the three packages it uses: `@audio/neural-runtime`, `@audio/resample-sinc` and `fourier-transform`.

### Beat This!

The licence of the converted model is MIT, as given on the page of the model (`openmirlab/beat-this-onnx`), with the copyright of the Institute of Computational Perception, JKU Linz, 2024. This note of the original authors is quoted on the page:

> Note that some of the training files are fully copyrighted or under limited Creative Commons licenses, and it is up to the user to assess whether this may impact their use case.

### Tesseract.js and the English data

Tesseract.js 7.0.0 is licensed under the Apache License 2.0 (`license` in `package.json`, and the file `LICENSE.md`). The package `@tesseract.js-data/eng` 1.0.0, which holds the English data, has `MIT` as the licence in `package.json` and holds no other licence text. See the package page: https://github.com/naptha/tessdata.

### onnxruntime-node

onnxruntime-node 1.31.1, which runs the models, is licensed under the MIT licence (`license` in `package.json`). The telemetry of the library is switched off: see [Host it yourself](hosting.md).
