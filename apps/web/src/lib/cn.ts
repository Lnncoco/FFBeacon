import { createCn } from 'cn/config';

/**
 * The app's type-scale utilities are not t-shirt sizes, so the default merge
 * tables mistake `text-meta` / `text-title` for text colors and drop them
 * whenever a color class is present. Registering them as font sizes makes
 * `cn('text-title text-brand')` keep both, and lets a caller's size override a
 * primitive's built-in `text-sm`.
 */
export const cn = createCn({
  extend: {
    classGroups: {
      'font-size': [{ text: ['2xs', 'meta', 'body-sm', 'body', 'title', 'page', 'metric'] }],
    },
  },
});
