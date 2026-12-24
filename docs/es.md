# Módem GSM

Envíe SMS desde sus escenas y reaccione a los SMS y llamadas recibidos, con un
módem USB GSM / 3G / 4G y su tarjeta SIM: sin Internet, sin cuenta, sin
servicio de terceros. La integración habla los comandos AT normalizados (3GPP
TS 27.005 y 27.007), así que funciona con la mayoría de los módems: Huawei
E3372 en modo serie, SIMCom SIM800 / SIM7600, Quectel EC25, ZTE MF…

> Desarrollada sin el hardware: sus comentarios son bienvenidos. Se ha probado
> con un módem simulado que sigue las normas. Cuéntenos cómo funciona con el
> suyo en [GitHub](https://github.com/guim31/gladys-gsm-modem/issues).

## Requisitos

- Un módem USB que ofrezca un puerto serie AT (`/dev/ttyUSB0`,
  `/dev/ttyACM0`…). Un Huawei E3372 con el firmware HiLink (página web en
  192.168.8.1) no tiene puerto AT: necesita el firmware «stick».
- Una tarjeta SIM con una tarifa que incluya SMS. Se aplican las tarifas de su
  operador.
- Una máquina donde esté conectado el módem y que comparta su puerto serie en
  la red (sección siguiente). Puede ser la propia máquina de Gladys.

## Compartir el puerto serie

Las integraciones de Gladys se ejecutan en un contenedor aislado, sin acceso a
los puertos USB. Se llega al módem a través de un «puente serie»: un pequeño
programa que comparte el puerto serie en un puerto TCP, en modo bruto. Solo un
programa a la vez puede usar el módem: detenga ModemManager si se ejecuta en
esa máquina (`sudo systemctl disable --now ModemManager`).

### ser2net

Recomendado: ser2net está en todas las distribuciones Linux
(`sudo apt install ser2net`). En `/etc/ser2net.yaml`:

```yaml
connection: &gsm
  accepter: tcp,2000
  connector: serialdev,/dev/serial/by-id/usb-HUAWEI_Mobile-if00-port0,115200n81,local
  options:
    kickolduser: true
```

Tome el nombre de su módem en `/dev/serial/by-id/` (no cambia al reiniciar, a
diferencia de `/dev/ttyUSB0`) y luego `sudo systemctl restart ser2net`.

### socat

Para una prueba rápida:

```sh
socat TCP-LISTEN:2000,reuseaddr FILE:/dev/ttyUSB0,b115200,raw,echo=0
```

## Configuración

- **Dirección del puente serie**: la dirección de la máquina y el puerto TCP,
  p. ej. `192.168.1.20:2000`. En la propia máquina de Gladys, use su dirección
  en la red local, no `localhost` (que es el contenedor).
- **PIN de la SIM (si se pide)**: se introduce una vez cuando la SIM lo pide.
  Un PIN rechazado por la SIM (o cuya respuesta se perdió) nunca se vuelve a
  introducir solo, ni siquiera tras un reinicio, hasta que pulse **Volver a
  probar el PIN**: tres fallos bloquearían la SIM tras su PUK.
- **SMS por hora, como máximo**: por encima, se rechaza el envío. Cada SMS
  cuenta: un mensaje largo en tres partes a dos números cuenta como seis.
- **Colgar todas las llamadas entrantes**: justo después del disparador, quien
  llama oye la señal de ocupado.
- **Intervalo de actualización**: con qué frecuencia se leen la señal, la SIM
  y la red. Los SMS y las llamadas llegan al momento.
- **Idioma de nombres y mensajes**: nombres del dispositivo y de sus funciones,
  mensajes de las acciones de escena.

## El dispositivo

En cuanto el módem responde, aparece un dispositivo en la pestaña
Descubrimiento: «Módem GSM» seguido de su modelo. Sus funciones:

| Función            | Valor                                                 |
| ------------------ | ----------------------------------------------------- |
| Señal (barras)     | de 0 a 5, como las muestra un teléfono                |
| Señal (dBm)        | potencia recibida, de -113 a -51 dBm                  |
| SIM lista          | 1 cuando la SIM está desbloqueada y utilizable        |
| En la red móvil    | 1 cuando está registrado (red nacional o itinerancia) |
| Operador           | nombre de la red, mientras está registrado            |
| SMS enviados       | contados por la integración (cada parte de uno largo) |
| SMS recibidos      | contados por la integración                           |
| Llamadas recibidas | contadas por la integración                           |

## Acción de escena: Enviar un SMS

- **Números de teléfono**: hasta 10, separados por comas. Internacional
  (`+34…`), nacional (`6…`) o un número corto de su operador.
- **Texto**: escriba `{{` para insertar información de la escena. Un texto
  largo se envía en varios SMS que el teléfono vuelve a unir, hasta 10 SMS:
  1530 caracteres del alfabeto GSM, o 670 si el texto contiene caracteres fuera
  de él (ê, ç, œ, emoji…).

Un SMS que no puede enviarse (sin red, límite alcanzado, número no válido) es
un error visible en los registros de la escena, y la escena continúa.

## Acción de escena: Colgar la llamada

Cuelga la llamada que suena en el módem: quien llama oye la señal de ocupado.
Úsela después del disparador Llamada entrante, por ejemplo para abrir el
portón gratis cuando llama un número conocido.

## Disparadores de escena

### SMS recibido

Una vez por SMS (uno largo, una vez llegadas todas sus partes). Filtro:
**Remitente**, exactamente como lo da la red (`+34612…`, o un nombre para un
servicio). Variables: remitente, texto del SMS, recibido a las (hora del
operador). Después, el SMS se borra de la SIM, que nunca se llena.

### Llamada entrante

Una vez por llamada, con el número de quien llama (vacío si está oculto).
Filtro: **Llamante**. El módem nunca contesta.

## Widget

El widget «Módem GSM» muestra la señal, los SMS enviados en esta hora, el módem
con su operador, la tarjeta SIM y los últimos SMS y llamadas (números
ocultados: un panel puede ser público). Sus ajustes ocultan los últimos
eventos y el botón **Actualizar**.

## Acciones de la pantalla de configuración

- **Probar la conexión**: lee el módem ahora y muestra su modelo, la tarjeta
  SIM, la red, el operador y la señal.
- **Enviar un SMS de prueba**: envía un SMS al número introducido, con el mismo
  límite por hora.
- **Volver a probar el PIN**: permite un nuevo intento con el PIN de la
  configuración.

## Ejemplos de escenas

- Alarma disparada → Enviar un SMS a su teléfono, con el nombre del sensor.
- SMS recibido de su número con el texto «calefacción on» → encender la
  calefacción y luego Enviar un SMS «hecho» al remitente (variable del
  disparador).
- Llamada entrante de un número de la familia → abrir el portón y luego Colgar
  la llamada.

## Solución de problemas

- «Sin conexión con el puente serie»: ser2net no se ejecuta, la dirección o el
  puerto son incorrectos, o un cortafuegos bloquea.
- «El puente responde, el módem no»: puerto serie incorrecto (un módem ofrece
  varios: pruebe los demás), velocidad incorrecta, u otro programa (a menudo
  ModemManager) ocupa el puerto.
- «El módem no está en la red móvil»: antena, cobertura, o una tarifa sin la
  red que usa el módem.
- «PIN rechazado por la SIM»: corrija el PIN si es necesario y pulse **Volver
  a probar el PIN**. Tras tres fallos, la SIM pide su PUK: desbloquéela antes
  en un teléfono.

## Límites

- Solo SMS y llamadas: ni datos móviles, ni voz, ni MMS.
- Un módem por integración.
- Como máximo 20 SMS por acción (partes × destinatarios): un envío ocupa el
  módem unos segundos por SMS.
- Las escenas reciben los primeros 1000 caracteres de un SMS recibido.
- Los SMS ya leídos que estaban en la SIM antes se borran sin activar el
  disparador.
- Las partes de un SMS largo recibido se esperan 10 minutos; después se
  transmite lo que ha llegado, con «…» en lugar de una parte que falte.
- Los SMS se leen y se envían en modo PDU, el modo que implementan todos los
  módems.
