# Ajuste de tracción

Subir desde Arduino IDE las dos Minis y el ESP8266 con esta revisión. La UI y el protocolo I2C v2 envían al firmware el PWM mínimo y el incremento de rampa. El montaje conserva las polaridades.

ESP8266: durante avance o retroceso, la dirección progresiva reduce el lateral interior hasta cero con dirección máxima y conserva el pivote cuando no se pide avance.

Minis: salida independiente por motor. El objetivo PWM es el mayor entre el comando recibido y el mínimo configurado. El valor mínimo inicial es 20 de un máximo de 255. La aceleración usa una rampa independiente por motor, inicializada en 6 PWM cada 50 ms, hasta alcanzar la potencia pedida. La reducción, STOP y el watchdog de 300 ms apagan el motor inmediatamente. Al invertir, el firmware pausa un ciclo de control.

La curva Reactiva, Lineal o Progresiva solo cambia la orden analógica que genera la UI antes de mezclar avance y giro. No modifica el PWM mínimo ni la rampa. El modo feedback por encoder sigue desactivado porque fullScalePps=0 en las cuatro ruedas.

Prueba: con las ruedas levantadas, verificar avance, retroceso, giro, STOP y desconexión. En el suelo, probar las tres curvas con recorridos parciales del HOTAS y mantener constantes la potencia, el PWM mínimo y la rampa. Ajustar el PWM mínimo con el menor valor que inicia las cuatro ruedas de forma consistente.

Los encoders solos no prueban adherencia. No comparar velocidades entre ruedas para aumentar la potencia, porque una rueda en el aire podría aumentar la consigna. Verificar pérdida de transiciones antes de habilitar el feedback.
