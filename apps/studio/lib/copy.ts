/**
 * Copy words. A page without HTTPS has no `navigator.clipboard`: the Studio on a phone, at the address of the computer
 * (COREPRODUC-1117). There the older way of each browser does it, with a field that has the words selected.
 */
export async function copyText(words: string): Promise<void> {
  if (navigator.clipboard) return navigator.clipboard.writeText(words);
  const back = document.activeElement as HTMLElement | null;
  const field = document.createElement("textarea");
  field.value = words;
  field.readOnly = true; // no keyboard on a phone
  field.style.cssText = "position:fixed;top:0;opacity:0;font-size:16px";
  (back?.closest("dialog") || document.body).append(field); // an open dialog lets only its own fields have the focus
  field.select();
  field.setSelectionRange(0, words.length); // iOS
  const done = document.execCommand("copy");
  field.remove();
  back?.focus({ preventScroll: true });
  if (!done) throw new Error("this browser did not copy it");
}
