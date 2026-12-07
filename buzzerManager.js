const EventEmitter = require('events');

class BuzzerManager extends EventEmitter {
  constructor() {
    super();
    this.devices = [];
    this.ledStates = new Array(8).fill(false);
    this.initHardware();
  }

  initHardware() {
    try {
      const nodeBuzzers = require('node-buzzers');
      // node-buzzers gère les contrôleurs Buzz! USB (filaires et dongles sans fil)
      const buzz = nodeBuzzers();
      this.devices.push(buzz);

      buzz.onPress((ev) => {
        // ev.button === 0 correspond au gros bouton rouge
        // Si plusieurs dongles sont gérés par la lib, controller peut aller au-delà de 4,
        // sinon l'index est 0..3 pour le dongle 1
        if (ev.button === 0) {
          const buzzerIndex = ev.controller - 1; // 0 à 7
          this.emit('buzz', { buzzerId: `hw-${buzzerIndex}` });
        }
      });

      buzz.onError((err) => {
        console.warn('[Buzzer Hardware] Info/Erreur LED ou HID:', err.message || err);
      });

      console.log('✅ Pilote Buzzers PlayStation initialisé.');
    } catch (e) {
      console.log('ℹ️ Aucun dongle buzzer détecté au démarrage (Mode simulation clavier/mobile actif).');
    }
  }

  // Met à jour les LEDs physiques (tableau de booléens pour les buzzers 0..7)
  setLeds(statesMap) {
    // statesMap: { 'hw-0': true, 'hw-1': false, ... }
    for (let i = 0; i < 8; i++) {
      this.ledStates[i] = !!statesMap[`hw-${i}`];
    }

    if (this.devices.length > 0) {
      try {
        // Dongle 1 (buzzers 0..3)
        this.devices[0].setLeds(
          this.ledStates[0],
          this.ledStates[1],
          this.ledStates[2],
          this.ledStates[3]
        );
      } catch (e) {
        // Certains anciens modèles sans LED renvoient une erreur ignorée ici
      }
    }
  }
}

module.exports = BuzzerManager;
