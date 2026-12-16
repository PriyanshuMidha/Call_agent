// Call results a staff member can pick. Each maps to a shop status, which maps to a color.
//   not_called -> red, not_picked -> yellow, callback -> blue, picked -> green
// Edit these lists to change the buttons staff see.
const WHATSAPP = 'Add to WhatsApp';
const CALL_LATER = 'Call me later';

const OUTCOMES = {
  picked: ['Picked', WHATSAPP],
  callback: [CALL_LATER],
  not_picked: ['Not picked', 'Rejected'],
};

const STATUSES = ['not_called', 'not_picked', 'callback', 'picked'];

function statusFor(outcome) {
  for (const st of Object.keys(OUTCOMES)) if (OUTCOMES[st].includes(outcome)) return st;
  return null;
}

module.exports = { OUTCOMES, STATUSES, statusFor, WHATSAPP, CALL_LATER };
