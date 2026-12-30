// Without this script the page still has everything; only the copy buttons are missing.
for (const pre of document.querySelectorAll("pre[data-copy]")) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Copy";
  button.setAttribute("aria-live", "polite");
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(pre.textContent.trim());
      button.textContent = "Copied";
    } catch {
      button.textContent = "Select and copy it";
    }
    setTimeout(() => {
      button.textContent = "Copy";
    }, 2000);
  });
  const box = document.createElement("div");
  box.className = "copy";
  pre.replaceWith(box);
  box.append(pre, button);
}
