/**
 * Inline script of the root layout (T-615). A form whose only handler is `onSubmit` is a plain GET
 * form until React has hydrated it: a click in that moment reloads the page, loses the text and
 * puts every named field in the address, the browser history and the access logs. The script stops
 * the browser's own submit of a form with neither `method` nor `action`; the typed values stay.
 * Filter forms and sign-out name a method, and React puts one of the two on server action forms.
 * Hydrated forms are unaffected: their handlers still run, and they never submit natively.
 */
export const SUBMIT_GUARD =
  "addEventListener('submit',function(event){var form=event.target;" +
  "if(!form.hasAttribute('method')&&!form.hasAttribute('action'))event.preventDefault()},true)";
