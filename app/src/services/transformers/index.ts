import type { Transformer } from './types';
import { footnoteTransformer } from './footnote';
import { languageTransformer } from './language';
import { latexTransformer } from './latex';
import { mathmlTransformer } from './mathml';
import { punctuationTransformer } from './punctuation';
import { whitespaceTransformer } from './whitespace';
import { blankLinesTransformer } from './blankLines';
import { sanitizerTransformer } from './sanitizer';
import { simpleccTransformer } from './simplecc';
import { styleTransformer } from './style';
import { proofreadTransformer } from './proofread';
import { warichuTransformer } from './warichu';
import { nbspTransformer } from './nbsp';

export { TRANSFORM_PIPELINE_VERSION } from './version';

export const availableTransformers: Transformer[] = [
  mathmlTransformer,
  punctuationTransformer,
  footnoteTransformer,
  languageTransformer,
  styleTransformer,
  whitespaceTransformer,
  blankLinesTransformer,
  latexTransformer,
  sanitizerTransformer,
  simpleccTransformer,
  nbspTransformer,
  proofreadTransformer,
  warichuTransformer,
  // Add more transformers here
];
