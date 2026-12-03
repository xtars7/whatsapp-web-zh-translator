const enabledInput = document.getElementById("enabled");
const status = document.getElementById("status");

function render(enabled) {
  enabledInput.checked = enabled;
  status.textContent = enabled ? "翻译已启用" : "翻译已停用";
}

chrome.storage.local.get({ enabled: false }).then(({ enabled }) => {
  render(enabled === true);
  enabledInput.disabled = false;
}).catch(() => { status.textContent = "无法读取设置，请重开扩展面板。"; });

enabledInput.addEventListener("change", async () => {
  const requested = enabledInput.checked;
  enabledInput.disabled = true;
  try {
    await chrome.storage.local.set({ enabled: requested });
    render(requested);
  } catch {
    enabledInput.checked = !requested;
    status.textContent = "未能保存设置，请重试。";
  } finally {
    enabledInput.disabled = false;
  }
});
