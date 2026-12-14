// src/config.js — ランキングの接続先（公開してよい値だけを書く）
// 管理用キー（secret key / service_role）は絶対に書かない（NF-06）。
// supabaseUrl か supabasePublishableKey が空なら、rankingMode が 'supabase' でもモックで動く。
// URL に ?ranking=mock を付けると、本番設定のままモックで動かせる（開発・確認用）。
export const config = {
  rankingMode: 'supabase',      // 'mock' または 'supabase'
  supabaseUrl: 'https://qjmplffqwgddohzxuwrr.supabase.co',
  supabasePublishableKey: 'sb_publishable_ojy-N6J_NkjhD2R_zxj9qw_vs118nLh', // 公開キー（ページに載ってよい）
};
