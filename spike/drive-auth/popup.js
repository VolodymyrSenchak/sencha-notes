const logElement = document.getElementById("log");

const show = async () => {
  const { lines = [] } = await chrome.storage.local.get("lines");
  logElement.textContent = lines.join("\n") || "No results yet.";
};

chrome.storage.onChanged.addListener(show);
show();

document.querySelectorAll("[data-action]").forEach((button) => {
  button.addEventListener("click", async () => {
    button.disabled = true;
    await chrome.runtime.sendMessage(button.dataset.action);
    button.disabled = false;
  });
});
document.getElementById("copy").addEventListener("click", () => navigator.clipboard.writeText(logElement.textContent));
document.getElementById("clear").addEventListener("click", () => chrome.storage.local.remove("lines"));
