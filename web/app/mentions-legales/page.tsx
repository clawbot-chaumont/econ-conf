import type { Metadata } from "next";
import { AudienceSwitch } from "@/components/AudienceOptOut";
import { LegalLink, LegalPage, type LegalSection } from "@/components/LegalPage";
import { canonicalUrl } from "@/lib/urls";

const TITLE = "Mentions légales";
const DESCRIPTION =
  "Mentions légales d’econWIP.eu : éditeur, hébergement, propriété intellectuelle, données personnelles, responsabilité et droit applicable.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: canonicalUrl("/mentions-legales") },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: canonicalUrl("/mentions-legales"),
  },
};

const INTRO = [
  {
    kind: "p" as const,
    body: "Conformément à l’article 6 de la loi n° 2004-575 du 21 juin 2004 pour la confiance dans l’économie numérique (LCEN), voici les informations légales relatives au site econWIP.eu.",
  },
];

const SECTIONS: LegalSection[] = [
  {
    title: "Éditeur du site",
    blocks: [
      { kind: "p", body: "Le site econWIP.eu est édité par :" },
      {
        kind: "ul",
        items: [
          "Nom et prénom : Antoine Baena, particulier, éditeur non professionnel",
          "Courriel : econWIP@antoinebaena.com",
        ],
      },
    ],
  },
  {
    title: "Directeur de la publication",
    blocks: [
      {
        kind: "p",
        body: "Le directeur de la publication est Antoine Baena, en qualité d’éditeur du site.",
      },
    ],
  },
  {
    title: "Hébergeur",
    blocks: [
      { kind: "p", body: "Le site est hébergé par :" },
      {
        kind: "ul",
        items: [
          "Raison sociale : Cloudflare, Inc.",
          "Adresse : 101 Townsend St, San Francisco, CA 94107, États-Unis",
          "Téléphone : +1 (888) 993-5273",
          "Site web : https://www.cloudflare.com/",
        ],
      },
    ],
  },
  {
    title: "Propriété intellectuelle",
    blocks: [
      {
        kind: "p",
        body: "L’ensemble des contenus du site econWIP.eu (textes, analyses, données élaborées, graphiques, logos, charte graphique, code source, structure) est protégé par le Code de la propriété intellectuelle et appartient à l’éditeur, sauf mention contraire.",
      },
      {
        kind: "p",
        body: "Toute reproduction, représentation, modification ou exploitation, totale ou partielle, sans autorisation écrite préalable de l’éditeur est interdite et constitue une contrefaçon (art. L. 335-2 et suivants du CPI). Les courtes citations sont permises dans le respect de l’article L. 122-5 du CPI, à condition d’indiquer clairement la source et l’adresse du site.",
      },
      {
        kind: "p",
        body: "Les marques et logos de tiers éventuellement cités restent la propriété de leurs titulaires. Les données publiques réutilisées sur le site conservent la licence de leur producteur : les identifiants et métadonnées d’institutions proviennent du Research Organization Registry (ROR), publiés sous licence CC0 1.0 ; les données de localisation de ROR proviennent de GeoNames, sous licence CC BY 4.0.",
      },
    ],
  },
  {
    title: "Données personnelles et cookies",
    blocks: [
      {
        kind: "p",
        body: "Le responsable du traitement des données personnelles collectées sur le site est Antoine Baena, éditeur du site (coordonnées ci-dessus).",
      },
      {
        kind: "p",
        body: "Les données sont traitées conformément au Règlement (UE) 2016/679 (RGPD) et à la loi n° 78-17 du 6 janvier 1978 modifiée. Le site traite deux catégories de données : les informations publiques sur les auteurs et leurs publications, agrégées à partir des sites de conférences académiques, et des données de navigation pour la mesure d’audience.",
      },
      {
        kind: "p",
        body: (
          <>
            Vous disposez d’un droit d’accès, de rectification, d’effacement, de limitation, d’opposition
            et de portabilité sur vos données. Pour l’exercer, écrivez à econWIP@antoinebaena.com. Vous
            pouvez aussi introduire une réclamation auprès de la CNIL (cnil.fr). Le détail des
            traitements, des durées de conservation et des destinataires figure dans la{" "}
            <LegalLink href="/politique-de-confidentialite/">Politique de confidentialité</LegalLink>.
          </>
        ),
      },
      {
        kind: "p",
        lead: "Cookies.",
        body: "Le site utilise PostHog pour établir des statistiques de fréquentation, dans des conditions qui dispensent de recueillir votre consentement (aucun profil individuel, adresse IP non conservée, aucune réutilisation des données). Cloudflare, qui héberge le site, propose aussi une mesure de fréquentation (Cloudflare Web Analytics) qui, selon Cloudflare, n’utilise ni cookie ni stockage local. Vous pouvez vous opposer à la mesure PostHog à tout moment avec le sélecteur ci-dessous ou le lien « Désactiver la mesure d’audience » en bas de page.",
      },
      { kind: "node", node: <AudienceSwitch /> },
    ],
  },
  {
    title: "Responsabilité, liens externes et droit applicable",
    blocks: [
      {
        kind: "p",
        lead: "Responsabilité.",
        body: "L’éditeur s’efforce de fournir des informations exactes et à jour, sans garantie d’exhaustivité ni d’absence d’erreur. Les contenus sont publiés à titre informatif et ne constituent ni un conseil juridique, financier ou en investissement, ni une offre. L’éditeur ne peut être tenu responsable de l’usage qui en est fait, ni d’une interruption temporaire du site pour maintenance ou raison technique.",
      },
      {
        kind: "p",
        lead: "Liens hypertextes.",
        body: "Le site peut contenir des liens vers des sites tiers. L’éditeur n’exerce aucun contrôle sur leur contenu et décline toute responsabilité à leur égard. Un lien vers econWIP.eu est libre, à condition de ne pas porter atteinte à l’image du site ni de laisser croire à un partenariat inexistant.",
      },
      {
        kind: "p",
        lead: "Droit applicable.",
        body: "Les présentes mentions sont soumises au droit français. En cas de litige, et à défaut de règlement amiable, les tribunaux français sont compétents, sous réserve des règles impératives applicables aux consommateurs.",
      },
    ],
  },
];

export default function MentionsLegalesPage() {
  return (
    <LegalPage
      title={TITLE}
      intro={INTRO}
      sections={SECTIONS}
      updated="18 décembre 2026"
    />
  );
}
