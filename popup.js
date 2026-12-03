const enabledInput = document.getElementById("enabled");
const autoIncomingInput = document.getElementById("autoIncoming");
const status = document.getElementById("status");
const defaults = { enabled: false, autoIncoming: false };

function render({ enabled, autoIncoming }) {
  enabledInput.checked = enabled === true;
  enabledInput.disabled = false;
  autoIncomingInput.checked = autoIncoming === true;
  autoIncomingInput.disabled = !enabledInput.checked;
  status.textContent = enabledInput.checked ? "翻译已启用" : "翻译已停用";
}

chrome.storage.local.get(defaults).then(render)
  .catch(() => { status.textContent = "无法读取设置，请重开扩展面板。"; });

for (const input of [enabledInput, autoIncomingInput]) {
  input.addEventListener("change", async () => {
    const requested = { enabled: enabledInput.checked, autoIncoming: autoIncomingInput.checked };
    enabledInput.disabled = autoIncomingInput.disabled = true;
    try {
      await chrome.storage.local.set({ [input.id]: input.checked });
      render(requested);
    } catch {
      render({ ...requested, [input.id]: !input.checked });
      status.textContent = "未能保存设置，请重试。";
    }
  });
}
