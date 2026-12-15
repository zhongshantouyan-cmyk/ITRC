# 外部帳號就緒後的接入步驟

本次先完成社務工作流程。帳號購買、API 啟用、模型選擇和真實授權驗收留待帳號就緒後進行；新增設定頁說明不代表這些外部服務已成功連線。

正式工作台：https://nsysu-itrc.vercel.app/ops?view=settings

所有秘密僅存於後端部署環境。前端設定頁顯示缺少的設定名稱及後續步驟，不提供 API 金鑰、密碼或服務帳號私鑰的輸入與讀回。

## 可先使用的流程

- 活動、任務、跨組交接與財務流程不依賴 AI 帳號。
- 文案可自行填寫、貼回自己的 AI 產出，或使用明確標示的基本草稿。
- 已完成的 Canva OAuth 連線與可編輯匯入模式可沿用，不必因準備購買新帳號而停用。
- 試算表可先以 CSV 或複製欄列方式預覽、匯入；稍後 API 讀取仍進入同一個預覽／去重流程。

## 接入與驗收

| 服務 | 接入條件 | 帳號就緒後的驗收 |
| --- | --- | --- |
| AI 文案 | 後端設定 OPENAI_API_KEY 與明確選定的 OPENAI_MODEL；沿用 Responses API adapter | 在測試活動建立一則宣傳並產生草稿，核對工作結果、generationMethod、完整文案及三頁文字；失敗時保留失敗狀態，不改稱 AI 成功。 |
| Canva | 沿用 CANVA_CLIENT_ID、CANVA_CLIENT_SECRET、CANVA_REDIRECT_URI 與現有 OPS_TOKEN_ENCRYPTION_KEY；保留 OPS_FRONTEND_ORIGIN，在工作台用預定帳號完成授權 | 文案只確認一次，產生設計後讀回並開啟編輯器，檢查文字及圖層；再次按同版生成應回到同一工作／成品。 |
| Google Sheets | 來源專案已啟用 Sheets API、指定表格共用給管理頁列出的服務帳號、OPS_SHEET_SOURCES_JSON 有固定來源鍵與有界限的讀取範圍 | 選來源後讀取並預覽，確認後匯入；再次讀取／匯入得到零新增。原表不會被改寫。 |

Canva 正式回呼：

    https://itrc-eight.vercel.app/api/ops/connections/canva/callback

前端返回位置：

    https://nsysu-itrc.vercel.app

目前的可編輯匯入與 Autofill 是不同模式。購買帳號後也不自動更換模式或母版；若要使用 Autofill，須另確認該帳號的 API 權益、母版 dataset 與精確欄位對照。既有工作保留原模式，不能把匯入成功記為 Autofill 成功。

## 不呼叫外部服務的設定檢查

安裝 server 依賴後，可在持有相同後端環境變數的可信環境執行：

    node scripts/check-ops-integrations.cjs
    node scripts/check-ops-integrations.cjs --json

程式只讀目前 process environment，不自動載入任何檔案，不讀取 OAuth token 儲存層、不呼叫供應商。輸出只有整合名稱、設定狀態及缺少或格式錯誤的變數名稱，沒有秘密值。OAuth 模式會另檢查 OPS_TOKEN_ENCRYPTION_KEY 是否為 32 位元組的標準 Base64；保留現有金鑰，不要為了通過檢查而重新產生，否則既有授權可能無法解密。

退出碼 0 表示本次環境設定靜態檢查未發現缺項或格式錯誤，1 表示有項目需補正，2 表示命令格式有誤；三者都不是外部權益或正式驗收結果。若設定可用的靜態 Canva Token，檢查器可以不要求 OAuth 保存金鑰，但無法判斷資料庫是否已有優先使用的 OAuth 連線；仍須由工作台的帳戶連線卡確認實際狀態。設定頁的「設定已提供」也不表示帳戶授權或成品編輯已通過。

完整服務設定與既有失敗處理邊界，見 [provider-setup.md](../server/ops/provider-setup.md)。帳號啟用後的正式結果應另記於驗收紀錄，包含時間、部署版本、操作結果及尚未完成項目。
