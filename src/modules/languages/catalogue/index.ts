/*
 * The words of the app, one folder per feature (f01-f12) and `core` (ADR 0011 Decision 1). This file merges all thirteen
 * folders and lists every one from the start, so no card edits it again.
 *
 * A card that adds a word puts it in its own feature's folder (`catalogue/f08/en.ts` and `hi.ts`), whatever the key's
 * prefix. A card that needs a word another feature already has reuses that key; it does not move it. `core` holds only
 * the words `p6-languages-catalogue-per-feature` moved there (`app.name`, `nav.*`, `notfound.*`, `error.*`), so no card
 * adds to it. A key is defined in one folder only: test/languages-catalogue.test.ts.
 */
import coreEn from './core/en.ts';
import coreHi from './core/hi.ts';
import f01En from './f01/en.ts';
import f01Hi from './f01/hi.ts';
import f02En from './f02/en.ts';
import f02Hi from './f02/hi.ts';
import f03En from './f03/en.ts';
import f03Hi from './f03/hi.ts';
import f04En from './f04/en.ts';
import f04Hi from './f04/hi.ts';
import f05En from './f05/en.ts';
import f05Hi from './f05/hi.ts';
import f06En from './f06/en.ts';
import f06Hi from './f06/hi.ts';
import f07En from './f07/en.ts';
import f07Hi from './f07/hi.ts';
import f08En from './f08/en.ts';
import f08Hi from './f08/hi.ts';
import f09En from './f09/en.ts';
import f09Hi from './f09/hi.ts';
import f10En from './f10/en.ts';
import f10Hi from './f10/hi.ts';
import f11En from './f11/en.ts';
import f11Hi from './f11/hi.ts';
import f12En from './f12/en.ts';
import f12Hi from './f12/hi.ts';

export const en = {
  ...coreEn,
  ...f01En,
  ...f02En,
  ...f03En,
  ...f04En,
  ...f05En,
  ...f06En,
  ...f07En,
  ...f08En,
  ...f09En,
  ...f10En,
  ...f11En,
  ...f12En,
};

export const hi: Record<keyof typeof en, string> = {
  ...coreHi,
  ...f01Hi,
  ...f02Hi,
  ...f03Hi,
  ...f04Hi,
  ...f05Hi,
  ...f06Hi,
  ...f07Hi,
  ...f08Hi,
  ...f09Hi,
  ...f10Hi,
  ...f11Hi,
  ...f12Hi,
};
