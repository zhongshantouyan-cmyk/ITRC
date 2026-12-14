const GUIDES = {
  drafting: {
    title: 'AI 文案',
    description: '用活動資料與宣傳重點整理貼文和圖卡文字。',
    available: '現在可自行填寫、貼上文案，或產生有標示的基本草稿。',
    steps: ['管理者設定 API 金鑰及選用模型。', '回到活動內產生一則草稿，確認內容與工作結果。'],
  },
  canva: {
    title: 'Canva 可編輯設計',
    description: '使用確認過的文案建立設計，讓行銷接著調整。',
    available: '已連接的帳號可沿用；也能直接附上 Canva 編輯連結。',
    steps: ['在下方連接持有設計權限的 Canva 帳號。', '用已確認文案建立設計，再打開成品檢查文字與圖層。'],
  },
  sheets: {
    title: 'Google 試算表',
    description: '讀取指定來源表，預覽後帶入活動、宣傳或任務。',
    available: '現在可上傳 CSV，或直接貼上試算表欄列匯入。',
    steps: ['啟用來源專案的 Sheets API，將指定表格共用給下方服務帳號。', '由管理者設定來源表與固定識別欄，再按「讀取並預覽」。'],
  },
};

export const INTEGRATION_GUIDES = Object.entries(GUIDES).map(([key, guide]) => ({ key, ...guide }));

// Configuration is not evidence of an authorized account or a successful job.
export function integrationReadiness(key, item = {}, demo = false) {
  if (demo || item.status === 'demo') return {
    label: '練習模式', tone: 'neutral',
    message: '這裡只展示操作流程，不連接外部帳號。',
  };
  if (item.status === 'configuration_invalid') return {
    label: '設定需修正', tone: 'red',
    message: item.detail || '連線設定格式有誤，請由管理者修正後再試。',
  };
  if (item.configured === true || ['configured', 'configured_unverified'].includes(item.status)) return {
    label: '設定已提供', tone: 'blue',
    message: item.detail || item.message || '請以實際操作確認帳號權限與結果。',
  };
  return {
    label: key === 'drafting' ? '可用基本草稿' : key === 'sheets' ? '可用檔案匯入' : '等待連接',
    tone: 'amber',
    message: item.detail || item.message || '外部帳號設定完成後即可啟用連線。',
  };
}
