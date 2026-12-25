// Les e-mails : courts, en français, en texte seul. Sans SMTP réglé, rien ne part et l'administrateur transmet les liens lui-même.
// Un envoi raté est dit à qui attend le lien ; seule une invitation est alors annulée, car son lien n'est montré à personne d'autre.

import { createTransport } from 'nodemailer';
import type { Config } from './config.ts';
import type { Log } from './log.ts';

export interface Message { to: string; subject: string; text: string }
export interface Mailer {
  readonly enabled: boolean;
  /** Vrai si le serveur d'envoi a accepté l'e-mail. */
  send(message: Message): Promise<boolean>;
}

export function openMailer(config: Pick<Config, 'smtpUrl' | 'mailFrom'>, log: Log): Mailer {
  if (!config.smtpUrl) return { enabled: false, send: async () => false };
  const transport = createTransport({ url: config.smtpUrl, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 }, { from: config.mailFrom });
  return {
    enabled: true,
    send: async ({ to, subject, text }) => {
      try {
        await transport.sendMail({ to: { name: '', address: to }, subject, text });
        return true;
      } catch (error) {
        // Ni l'adresse ni le texte : le texte porte un lien à usage unique.
        log('error', 'mail.failed', { subject, code: (error as { code?: string }).code, response: (error as { responseCode?: number }).responseCode });
        return false;
      }
    },
  };
}

const signature = '\n\n--\nviewer-bim';
/** Un nom choisi par quelqu'un d'autre, dans un e-mail : sur une ligne, court, et sans rien qui devienne un lien. */
const quoted = (name: string) => `« ${name.replace(/\s+/g, ' ').replace(/[./:@]+(?=\S)/g, ' ').slice(0, 80)} »`;

export const confirmMail = (to: string, link: string): Message => ({
  to, subject: 'Confirmez votre adresse',
  text: `Bonjour,\n\nPour choisir votre mot de passe et ouvrir votre compte, suivez ce lien (valable 24 heures) :\n${link}\n\nVous n’avez rien demandé ? N’ouvrez pas ce lien : sans lui, le compte reste fermé.${signature}`,
});

export const existingAccountMail = (to: string, base: string): Message => ({
  to, subject: 'Vous avez déjà un compte',
  text: `Bonjour,\n\nQuelqu’un, sans doute vous, a demandé un compte avec cette adresse. Vous en avez déjà un :\n${base}/app/compte.html\n\nMot de passe oublié ? La page de connexion permet d’en choisir un autre.\nVous n’avez rien demandé ? Rien n’a changé, il n’y a rien à faire.${signature}`,
});

export const resetMail = (to: string, link: string): Message => ({
  to, subject: 'Choisir un nouveau mot de passe',
  text: `Bonjour,\n\nPour choisir un nouveau mot de passe, ouvrez ce lien (valable une heure) :\n${link}\n\nVous n’avez rien demandé ? Votre mot de passe n’a pas changé, il n’y a rien à faire.${signature}`,
});

export const approvedMail = (to: string, link: string): Message => ({
  to, subject: 'Votre compte est ouvert',
  text: `Bonjour,\n\nVotre demande de compte a été validée. Pour choisir votre mot de passe et entrer, ouvrez ce lien (valable 7 jours) :\n${link}\n\nVous n’avez rien demandé ? N’ouvrez pas ce lien, et prévenez l’administrateur du serveur.${signature}`,
});

export const invitationMail = (to: string, link: string, by: string, where: string): Message => ({
  to, subject: 'Invitation à rejoindre un espace de travail',
  text: `Bonjour,\n\n${quoted(by)} vous invite à rejoindre ${quoted(where)}.\nPour accepter, ouvrez ce lien (valable 7 jours) :\n${link}\n\nVous ne connaissez pas cette personne ? Ignorez ce message.${signature}`,
});
