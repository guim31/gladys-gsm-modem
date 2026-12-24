# Modem GSM

Envoyez des SMS depuis vos scènes, et réagissez aux SMS et appels reçus, avec
un modem USB GSM / 3G / 4G et sa carte SIM : sans Internet, sans compte, sans
service tiers. L'intégration parle les commandes AT normalisées (3GPP TS 27.005
et 27.007) et fonctionne donc avec la plupart des modems : Huawei E3372 en mode
série, SIMCom SIM800 / SIM7600, Quectel EC25, ZTE MF…

> Développée sans le matériel : vos retours sont les bienvenus. Elle a été
> testée contre un modem simulé qui suit les normes. Dites-nous comment elle
> fonctionne avec le vôtre sur
> [GitHub](https://github.com/guim31/gladys-gsm-modem/issues).

## Prérequis

- Un modem USB qui expose un port série AT (`/dev/ttyUSB0`, `/dev/ttyACM0`…).
  Un Huawei E3372 au firmware HiLink (page web en 192.168.8.1) n'a pas de port
  AT : il lui faut le firmware « stick ».
- Une carte SIM avec un forfait qui comprend les SMS. Les tarifs de votre
  opérateur s'appliquent.
- Une machine où le modem est branché et qui partage son port série sur le
  réseau (section suivante). Ce peut être la machine de Gladys elle-même.

## Partager le port série

Les intégrations Gladys tournent dans un conteneur isolé, sans accès aux ports
USB. Le modem est joint par une « passerelle série » : un petit programme qui
partage le port série sur un port TCP, en mode brut. Un seul programme à la
fois peut utiliser le modem : arrêtez ModemManager s'il tourne sur cette
machine (`sudo systemctl disable --now ModemManager`).

### ser2net

Recommandé : ser2net est disponible dans toutes les distributions Linux
(`sudo apt install ser2net`). Dans `/etc/ser2net.yaml` :

```yaml
connection: &gsm
  accepter: tcp,2000
  connector: serialdev,/dev/serial/by-id/usb-HUAWEI_Mobile-if00-port0,115200n81,local
  options:
    kickolduser: true
```

Prenez le nom de votre modem dans `/dev/serial/by-id/` (il ne change pas au
redémarrage, contrairement à `/dev/ttyUSB0`), puis
`sudo systemctl restart ser2net`.

### socat

Pour un essai rapide :

```sh
socat TCP-LISTEN:2000,reuseaddr FILE:/dev/ttyUSB0,b115200,raw,echo=0
```

## Configuration

- **Adresse de la passerelle série** : l'adresse de la machine et le port TCP,
  ex. `192.168.1.20:2000`. Sur la machine de Gladys elle-même, utilisez son
  adresse sur le réseau local, pas `localhost` (qui désigne le conteneur).
- **Code PIN de la SIM (si demandé)** : saisi une fois quand la SIM le
  demande. Un PIN refusé par la SIM (ou dont la réponse s'est perdue) n'est
  jamais retapé seul, même après un redémarrage, tant que vous n'appuyez pas
  sur **Réessayer le code PIN** : trois échecs bloqueraient la SIM derrière son
  code PUK.
- **SMS par heure, au plus** : au-delà, l'envoi est refusé. Chaque SMS compte :
  un long message en trois parties à deux numéros compte pour six.
- **Raccrocher tous les appels entrants** : juste après le déclencheur,
  l'appelant entend la tonalité occupé.
- **Intervalle de rafraîchissement** : fréquence de lecture du signal, de la
  SIM et du réseau. Les SMS et appels arrivent au fil de l'eau.
- **Langue des noms et messages** : noms de l'appareil et de ses
  fonctionnalités, messages des actions de scène.

## L'appareil

Dès que le modem répond, un appareil apparaît dans l'onglet Découverte :
« Modem GSM » suivi de son modèle. Ses fonctionnalités :

| Fonctionnalité       | Valeur                                                  |
| -------------------- | ------------------------------------------------------- |
| Signal (barres)      | 0 à 5, comme un téléphone les affiche                   |
| Signal (dBm)         | puissance reçue, de -113 à -51 dBm                      |
| SIM prête            | 1 quand la SIM est déverrouillée et utilisable          |
| Sur le réseau mobile | 1 quand le modem est inscrit (réseau national ou itin.) |
| Opérateur            | nom du réseau, tant que le modem est inscrit            |
| SMS envoyés          | comptés par l'intégration (chaque partie d'un long SMS) |
| SMS reçus            | comptés par l'intégration                               |
| Appels reçus         | comptés par l'intégration                               |

## Action de scène : Envoyer un SMS

- **Numéros de téléphone** : jusqu'à 10, séparés par des virgules.
  International (`+33…`), national (`06…`) ou numéro court de votre opérateur.
- **Texte** : tapez `{{` pour insérer une information de la scène. Un long
  texte part en plusieurs SMS que le téléphone rassemble, jusqu'à 10 SMS :
  1530 caractères de l'alphabet GSM, ou 670 si le texte contient des
  caractères hors de cet alphabet (ê, ç, œ, emoji…).

Un SMS qui ne peut pas partir (pas de réseau, limite atteinte, numéro
invalide) est une erreur visible dans les logs de la scène, et la scène
continue.

## Action de scène : Raccrocher l'appel

Raccroche l'appel qui sonne sur le modem : l'appelant entend la tonalité
occupé. À utiliser après le déclencheur Appel entrant, par exemple pour ouvrir
le portail gratuitement quand un numéro connu appelle.

## Déclencheurs de scène

### SMS reçu

Une fois par SMS (un long, une fois toutes ses parties arrivées). Filtre :
**Expéditeur**, exactement tel que le réseau le donne (`+33639980012`, ou un nom
comme `AMELI` pour un service). Variables : expéditeur, texte du SMS, reçu à
(heure de l'opérateur). Le SMS est ensuite effacé de la SIM, qui ne se remplit
jamais.

### Appel entrant

Une fois par appel, avec le numéro de l'appelant (vide s'il est masqué).
Filtre : **Appelant**. Le modem ne décroche jamais.

## Widget

Le widget « Modem GSM » affiche le signal, les SMS envoyés dans l'heure, le
modem avec son opérateur, la carte SIM, et les derniers SMS et appels (numéros
masqués : un tableau de bord peut être public). Ses réglages masquent les
derniers événements et le bouton **Actualiser**.

## Actions de l'écran de configuration

- **Tester la connexion** : lit le modem maintenant et affiche son modèle, la
  carte SIM, le réseau, l'opérateur et le signal.
- **Envoyer un SMS de test** : envoie un SMS au numéro saisi, sous la même
  limite horaire.
- **Réessayer le code PIN** : autorise un nouvel essai du PIN de la
  configuration.

## Exemples de scènes

- Alarme déclenchée → Envoyer un SMS à votre téléphone, avec le nom du
  capteur.
- SMS reçu de votre numéro avec le texte « chauffage on » → allumer le
  chauffage, puis Envoyer un SMS « fait » à l'expéditeur (variable du
  déclencheur).
- Appel entrant d'un numéro de la famille → ouvrir le portail, puis Raccrocher
  l'appel.

## Dépannage

- « Pas de connexion à la passerelle série » : ser2net ne tourne pas, ou
  l'adresse ou le port est faux, ou un pare-feu bloque.
- « La passerelle répond, pas le modem » : mauvais port série (un modem en
  expose plusieurs : essayez les autres), mauvaise vitesse, ou un autre
  programme (souvent ModemManager) tient le port.
- « Le modem n'est pas sur le réseau mobile » : antenne, couverture, ou forfait
  sans le réseau qu'utilise le modem.
- « Code PIN refusé par la SIM » : corrigez le PIN si besoin, puis appuyez sur
  **Réessayer le code PIN**. Après trois échecs, la SIM demande son code PUK :
  débloquez-la d'abord dans un téléphone.

## Limites

- SMS et appels seulement : ni données mobiles, ni voix, ni MMS.
- Un modem par intégration.
- 20 SMS au plus par action (parties × destinataires) : un envoi occupe le
  modem quelques secondes par SMS.
- Les scènes reçoivent les 1000 premiers caractères d'un SMS reçu.
- Les SMS déjà lus présents sur la SIM avant l'intégration sont effacés sans
  déclencher de scène.
- Les parties d'un long SMS reçu sont attendues 10 minutes, puis ce qui est
  arrivé est transmis, avec « … » à la place d'une partie manquante.
- Les SMS sont lus et envoyés en mode PDU, le mode que tous les modems
  implémentent.
