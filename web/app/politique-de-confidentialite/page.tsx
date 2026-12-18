import type { Metadata } from "next";
import { LegalPage, type LegalSection } from "@/components/LegalPage";
import { canonicalUrl } from "@/lib/urls";

const TITLE = "Politique de confidentialité";
const DESCRIPTION =
  "Données personnelles traitées par econWIP.eu, finalités, bases légales, durées de conservation, sous-traitant de mesure d’audience et exercice de vos droits.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: canonicalUrl("/politique-de-confidentialite") },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: canonicalUrl("/politique-de-confidentialite"),
  },
};

const INTRO = [
  {
    kind: "p" as const,
    body: "econWIP.eu agrège des informations déjà publiées par des conférences académiques et mesure son audience avec PostHog. Cette page explique quelles données personnelles sont traitées, pourquoi, et comment exercer vos droits.",
  },
];

const SECTIONS: LegalSection[] = [
  {
    title: "Responsable du traitement",
    blocks: [
      {
        kind: "p",
        body: "Antoine Baena, particulier, éditeur du site. Contact : econWIP@antoinebaena.com.",
      },
    ],
  },
  {
    title: "Données issues des conférences académiques",
    blocks: [
      {
        kind: "p",
        lead: "Données traitées.",
        body: "Nom des auteurs, institution d’affiliation, titre et résumé (lorsqu’il est publié) de leur papier, rôle dans la session (auteur ou discutant), nom de la conférence, année de l’édition et lien vers la source. Le site ne traite aucune donnée sensible. Il ne traite pas d’adresse électronique comme donnée structurée, mais quelques adresses figurent dans les programmes sources, dans le champ d’affiliation ou le résumé de certains papiers ; elles sont reprises telles qu’elles apparaissent sur la source et retirées sur demande, à l’adresse ci-dessous.",
      },
      {
        kind: "p",
        lead: "Origine.",
        body: "Ces informations sont recueillies sur les programmes, actes et pages publiques des conférences listées sur la page Conférences du site ; chaque mention renvoie à sa source. Elles ne sont pas collectées auprès des personnes concernées elles-mêmes ; cette page tient lieu d’information au titre de l’article 14 du RGPD.",
      },
      {
        kind: "p",
        lead: "Finalité.",
        body: "Faciliter la recherche et la consultation de la production académique en économie par conférence, par auteur et par institution, et suivre les appels à communications et les dates limites publiés par les conférences.",
      },
      {
        kind: "p",
        lead: "Base légale.",
        body: "L’intérêt légitime de l’éditeur et du public à l’accès à l’information scientifique (article 6.1.f du RGPD). Les données sont limitées au strict nécessaire, ont un caractère professionnel et ont déjà été rendues publiques par les conférences.",
      },
      {
        kind: "p",
        lead: "Durée de conservation.",
        body: "Tant que l’information reste publiée par sa source, sauf demande d’effacement ou d’opposition acceptée.",
      },
      {
        kind: "p",
        lead: "Destinataires.",
        body: "Ces informations sont publiques et accessibles à tout visiteur du site. L’hébergeur intervient comme sous-traitant technique.",
      },
      {
        kind: "p",
        lead: "Opposition et effacement.",
        body: "Vous pouvez demander à tout moment la suppression ou la correction d’une mention vous concernant, sans avoir à justifier votre demande, en écrivant à econWIP@antoinebaena.com. L’éditeur répond dans un délai d’un mois.",
      },
    ],
  },
  {
    title: "Mesure d’audience (PostHog)",
    blocks: [
      {
        kind: "p",
        lead: "Outil et données.",
        body: "Le site utilise PostHog pour établir des statistiques de fréquentation. PostHog enregistre les pages vues, le type d’appareil et de navigateur, le pays approximatif et un cookie de mesure sans identification individuelle. L’adresse IP n’est pas conservée. Il n’y a ni relecture de session, ni capture automatique de saisies, ni profil individuel, ni croisement avec d’autres données, ni suivi entre sites.",
      },
      {
        kind: "p",
        lead: "Mesure Cloudflare.",
        body: "Cloudflare, qui héberge le site, propose aussi sa propre mesure de fréquentation (Cloudflare Web Analytics). Selon Cloudflare, cette mesure n’utilise ni cookie ni stockage local. Cloudflare intervient à ce titre comme hébergeur et sous-traitant technique.",
      },
      {
        kind: "p",
        lead: "Base légale et opposition.",
        body: "Cette mesure d’audience est limitée à des statistiques de fréquentation et remplit les conditions fixées par la CNIL pour être dispensée de consentement (article 82 de la loi Informatique et Libertés). Elle repose sur l’intérêt légitime de l’éditeur à connaître la fréquentation de son site (article 6.1.f du RGPD). Aucun bandeau n’est donc affiché. Vous pouvez vous y opposer à tout moment avec le lien « Désactiver la mesure d’audience » en bas de page : votre choix est enregistré sur votre appareil et plus aucune donnée n’est collectée depuis ce navigateur.",
      },
      {
        kind: "p",
        lead: "Durées.",
        body: "Cookie : 7 jours. Données d’audience : 25 mois maximum.",
      },
      {
        kind: "p",
        lead: "Sous-traitant et hébergement.",
        body: "PostHog agit comme sous-traitant de l’éditeur. Les données sont hébergées dans l’Union européenne (PostHog Cloud EU).",
      },
    ],
  },
  {
    title: "Vos droits",
    blocks: [
      {
        kind: "p",
        body: "Vous disposez des droits d’accès, de rectification, d’effacement, de limitation, d’opposition et, pour la mesure d’audience, de retrait du consentement. Écrivez à econWIP@antoinebaena.com ; une pièce d’identité n’est demandée qu’en cas de doute sérieux sur votre identité. Si votre demande reste sans réponse satisfaisante, vous pouvez saisir la CNIL (cnil.fr).",
      },
    ],
  },
];

export default function PolitiqueConfidentialitePage() {
  return (
    <LegalPage
      title={TITLE}
      intro={INTRO}
      sections={SECTIONS}
      updated="18 décembre 2026"
    />
  );
}
