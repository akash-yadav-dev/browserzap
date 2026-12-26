/**
 * Page engine: limits and the word lists the engine classifies with (roles, risk, sensitivity, verification pages).
 */

import { SENSITIVE_SOURCE } from '../types/sensitive';

// ─── Limits ──────────────────────────────────────────────────────────────────

export const MAX_NAME = 100;
export const MAX_CONTEXT = 60;
export const DEFAULT_MAX_ELEMENTS = 150;
export const HARD_MAX_ELEMENTS = 400;
export const DEFAULT_TEXT_CHARS = 4000;
export const HARD_TEXT_CHARS = 20000;
export const MAX_HEADINGS = 40;
export const MAX_CANDIDATES = 8;
/** On ambiguity the agent must be able to pick: 41 identical cards need more than 8. */
export const MAX_AMBIGUOUS_CANDIDATES = 50;
/**
 * Clickable non-semantic regions (pointer-cursor rows/cards) listed per
 * snapshot. They also share `maxElements` with the controls, so a page that
 * already fills the cap lists none; `limits.clickableTruncated` says so.
 */
export const MAX_CLICKABLE = 60;
export const SNAPSHOT_BUDGET_BYTES = 96 * 1024;

// ─── Vocabulary ──────────────────────────────────────────────────────────────

export const INTERACTIVE_ROLES = new Set([
  'button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox',
  'menuitemradio', 'option', 'combobox', 'listbox', 'textbox', 'searchbox', 'slider',
  'spinbutton', 'treeitem', 'gridcell',
]);

export const NAME_FROM_CONTENT = new Set([
  'button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox',
  'menuitemradio', 'option', 'treeitem', 'heading', 'gridcell', 'cell',
]);

export const TEXT_ROLES = new Set(['textbox', 'searchbox', 'spinbutton', 'combobox']);

export const CONTAINER_SELECTOR =
  'section,article,aside,nav,main,form,fieldset,dialog,header,footer,li,table,tr,' +
  '[role=region],[role=group],[role=dialog],[role=alertdialog],[role=form],[role=tabpanel],' +
  '[role=navigation],[role=complementary],[role=listitem],[role=row]';

/**
 * The words a button uses for deleting, paying and sending, in English and in the main other languages people browse in.
 * A word counts as a whole word in any alphabet (`\b` knows only a to z); Chinese, Japanese and Korean have no spaces, so
 * their words count anywhere. Payments decide the most: they ask in every mode, bypass mode included. Words can never be
 * complete, so a form that takes card details is a payment too, whatever its button says (`takesCard`).
 * One line each: tests/dialog-risk.test.mjs reads them.
 */
export const DESTRUCTIVE_RE =
  /(?<![\p{L}\p{M}\p{N}])(delete|remove|erase|destroy|discard|deactivate|terminate|revoke|unsubscribe|close (my )?account|cancel (my |the )?(subscription|order|plan|membership)|löschen|entfernen|konto schließen|kündigen|supprimer|effacer|résilier|se désabonner|eliminar|borrar|quitar|cancelar (la |mi )?suscripción|elimina|eliminare|cancella|rimuovi|excluir|apagar|remover|verwijderen|opzeggen|usuń|удалить|видалити|हटाएं|हटाएँ|मिटाएं|ลบ|حذف|xóa|xoá|hapus|מחק)(?![\p{L}\p{M}\p{N}])|删除|刪除|削除|삭제/iu;
export const FINANCIAL_RE =
  /(?<![\p{L}\p{M}\p{N}])(pay|payment|paypal|purchase|buy|checkout|check out|place (the |my |your |an? )?(order|bid)|bid now|submit order|(?<=^\s*)order(?=\s*$)|order now|pre-?order|(complete|confirm) (the |my |your )?(order|booking|reservation)|(book|reserve) (it )?now|book (and|&) pay|start (my |your |a )?(paid )?(subscription|membership|plan)|cash out|(issue|process|send|confirm) (a |the |full |partial )*refund|refund (order|payment|customer)|donate|transfer|send (money|funds)|add (funds|money)|top[- ]up|deposit|withdraw( (funds|money|cash))?(?=\s*$)|subscribe|renew|upgrade|bezahlen|jetzt zahlen|zahlung|zahlungspflichtig bestellen|kaufen|bestellen|bestellung (abschicken|aufgeben)|zur kasse|spenden|überweisen|abonnieren|payer|paiement|acheter|commander maintenant|(passer|valider) (la |ma )?commande|faire un don|virement|s['’]abonner|pagar|pago|comprar|finalizar (la )?compra|(realizar|hacer|tramitar) (el )?pedido|donar|transferir|suscribirse|paga|pagare|pagamento|acquista|acquistare|compra|ordina ora|effettua (l['’])?ordine|dona ora|bonifico|abbonati|pagamento|finalizar (a )?compra|(fazer|finalizar) (o )?pedido|doar|assinar|betaal|betalen|afrekenen|kopen|koop nu|bestelling plaatsen|doneren|overmaken|abonneren|zapłać|kup teraz|kupuję|öde|ödeme yap|satın al|оплатить|купить|оформить заказ|भुगतान|भुगतान करें|खरीदें|ऑर्डर करें|दान करें|thanh toán|mua|mua ngay|đặt hàng|chuyển (tiền|khoản)|bayar|beli|beli sekarang|pesan sekarang|ادفع|دفع|الدفع|شراء|اشتر|اشتري|إتمام الطلب|تأكيد الطلب|تحويل الأموال|לתשלום|תשלום|שלם|קנה|betala|köp|köp nu|betal|køb|kjøp|maksa|osta|zaplatit|koupit|objednat|fizetés|fizetek|megrendelés|plătește|cumpără|πληρωμή|αγορά|сплатити|купити|замовити)(?![\p{L}\p{M}\p{N}])|ชำระเงิน|จ่ายเงิน|ซื้อ|โอนเงิน|支付|付款|购买|購買|购買|結帳|结账|结算|支払|購入|注文を確定|결제|구매|주문하기/iu;
export const SIDE_EFFECT_RE =
  /(?<![\p{L}\p{M}\p{N}])(submit|send|post|publish|share|tweet|reply|comment|confirm|apply|book|reserve|sign up|invite|save changes|approve|accept|merge|deploy|start (my |your |a )?(free )?trial|senden|absenden|abschicken|veröffentlichen|teilen|antworten|kommentieren|bestätigen|buchen|reservieren|registrieren|einladen|envoyer|publier|partager|répondre|confirmer|réserver|s['’]inscrire|soumettre|enviar|publicar|compartir|responder|confirmar|reservar|registrarse|invia|inviare|pubblica|condividi|rispondi|conferma|prenota|registrati|compartilhar|verzenden|versturen|bevestigen|boeken|aanmelden|wyślij|gönder|отправить|опубликовать|надіслати|भेजें|जमा करें|साझा करें|ส่ง|โพสต์|ยืนยัน|إرسال|نشر|تأكيد|gửi|đăng|xác nhận|kirim|konfirmasi|שלח|skicka|odeslat|αποστολή)(?![\p{L}\p{M}\p{N}])|发送|發送|提交|发布|送信|投稿|보내기|제출|게시/iu;

/**
 * Beside card fields these words send the payment on: "Continue", "Confirm", "Save card", or a button that names an amount.
 * Only asked about a button that shares its form with card fields (`takesCard`); anywhere else they are ordinary steps.
 */
export const CARD_FORM_COMMIT_RE =
  /(?<![\p{L}\p{M}\p{N}])(continue|next|done|finish|proceed|complete|ok|okay|save|go|start|activate|agree|authori[sz]e|verify|add card|weiter|fertig|speichern|continuer|suivant|terminer|valider|enregistrer|continuar|siguiente|finalizar|guardar|aceptar|continua|avanti|salva|próximo|concluir|salvar|doorgaan|volgende|opslaan|dalej|zapisz|devam|kaydet|далее|продолжить|готово|сохранить|जारी रखें|आगे|tiếp tục|lanjutkan|متابعة|التالي)(?![\p{L}\p{M}\p{N}])|继续|繼續|下一步|完成|确认|確認|保存|次へ|続ける|完了|계속|다음|완료|확인|ดำเนินการต่อ|ถัดไป|[$€£¥₹₩₽]\s?\d|\d\s?[$€£¥₹₩₽]/iu;
/** Beside card fields these labels are card details too, although alone they could be anything ("Expiry", "Number"). */
export const CARD_FORM_FIELD_RE = /expir|valid (thru|until|through)|\bmm ?[/-] ?yy|^\W*number\W*$|gültig bis|ablauf|caduc|vencimiento|scadenza|validade|vervaldatum|срок действия|有效期|有効期限|유효기간/iu;

export const SENSITIVE_RE = new RegExp(SENSITIVE_SOURCE, 'i');

export const HUMAN_RE =
  /\b(verify (that )?you('re| are) (a )?human|are you a robot|i'?m not a robot|human verification|security check|security verification|verifying you are human|checking if the site connection is secure|captcha|checking your browser)\b|\bjust a moment\s*(\.\.\.|…)/i;
export const MFA_RE =
  /\b(two[- ]factor|2fa|multi[- ]factor|verification code|one[- ]time (pass)?code|authenticator app|enter the code)\b/i;
