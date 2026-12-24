// -----------------------------------------------------------------------------
// Scene action handlers (manifest `scene_actions`, Gladys 5.1+).
//
//   - send_sms: the recipients and the text are `string` fields, so Gladys
//     substitutes the scene variables in them before the action reaches the
//     integration ("{{triggerEvent.data.sender}}", the value of a sensor…);
//   - hang_up: hangs up the call ringing now (after an "Incoming call"
//     trigger, e.g. a free "ring to open" from a known number).
//
// A refused action (invalid number, empty text, hourly limit reached, modem
// not ready, no call ringing) throws: Gladys logs the reason in red and the
// scene goes on with the next action.
// -----------------------------------------------------------------------------

export const SCENE_ACTIONS = {
  async send_sms(hub, { fields = {} }) {
    const result = await hub.send({
      recipients: fields.phone_numbers,
      text: fields.message,
      origin: 'scene',
    });
    return { recipients: result.recipients, parts: result.parts };
  },

  async hang_up(hub) {
    await hub.hangUp('scene');
    return {};
  },
};
