"""The services Sellbird recommends, and the one link for each.

Every link to a recommended service comes from here: the dashboard, the CLI,
and the checks that say what to do next. The README, CLAUDE.md and
.env.example repeat the same links, and a test keeps them in step.

One service per job, chosen for being the best fit for that job, never for
paying a commission. A service whose link is an affiliate link says so
(``affiliate=True``), and ``DISCLOSURE`` names every one of them.

To swap in an affiliate link once its program has accepted you: change that
service's one line below (the url, and ``affiliate=True``). Nothing else
needs to change; the disclosure follows.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Service:
    name: str
    url: str
    affiliate: bool = False


# One line per service. Lines marked TODO wait for Ethan's own affiliate
# link: until then they are the service's plain sign-up page.
SERVICES = {
    "trulyinbox": Service("TrulyInbox", "https://trulyinbox.com/?via=sellbird", affiliate=True),
    "hunter": Service("Hunter", "https://hunter.io/users/sign_up"),  # TODO(affiliate): Hunter link, then affiliate=True
    "dataforseo": Service("DataForSEO", "https://app.dataforseo.com/register"),  # TODO(affiliate): DataForSEO link, then affiliate=True
    "zerobounce": Service("ZeroBounce", "https://www.zerobounce.net/members/signup"),  # TODO(affiliate): ZeroBounce link, then affiliate=True
    "reoon": Service("Reoon", "https://www.reoon.com/email-verifier/"),
}

# The free way each job is done with no account, where there is one.
FREE = {
    "businesses": "OpenStreetMap est intégré : aucun compte ni coût. La couverture est limitée pour les "
                  "métiers itinérants (couvreurs, plombiers), car il répertorie surtout les locaux.",
    "people": "Sellbird consulte le site de chaque entreprise pour trouver son responsable et le format "
              "de ses adresses e-mail. Aucun compte ni coût.",
}

# What each job is, the one service recommended for it, and why that one.
JOBS = {
    "warmup": {
        "label": "Préparer votre boîte de réception",
        "service": "trulyinbox",
        "why": "Ce service prépare une nouvelle boîte avant la prospection et aide à éviter les spams. "
               "Sellbird suit son taux de réception pour vous indiquer quand elle est prête.",
    },
    "verify": {
        "label": "Vérifier les adresses avant l’envoi",
        "service": "reoon",
        "why": "Son offre gratuite permet 600 vérifications par mois. Pour les domaines Microsoft 365 "
               "et Google Workspace qui acceptent toute adresse, ajoutez aussi ZeroBounce.",
    },
    "verify_catchall": {
        "label": "Vérifier les adresses Microsoft 365 et Google Workspace",
        "service": "zerobounce",
        "why": "Distingue les vraies adresses des fausses sur les domaines qui acceptent tout. "
               "100 vérifications gratuites par mois.",
    },
    "businesses": {
        "label": "Trouver plus d’entreprises",
        "service": "dataforseo",
        "why": "Une liste d’entreprises locales détaillée pour environ 0,37 $ les 1 000 résultats, "
               "avec téléphone, note et présence d’un site web. Un crédit gratuit de 1 $ permet de l’essayer.",
    },
    "people": {
        "label": "Trouver le bon interlocuteur dans chaque entreprise",
        "service": "hunter",
        "why": "Sa recherche par domaine repère le format des adresses en une requête. Sellbird peut "
               "ainsi vérifier une adresse au lieu de la deviner. 25 recherches gratuites par mois.",
    },
}

AFFILIATE_TAG = "(affiliate link)"


def link(service: str) -> str:
    return SERVICES[service].url


def tag(service: str) -> str:
    """"(affiliate link)" for a service whose link is one, else ''."""
    return AFFILIATE_TAG if SERVICES[service].affiliate else ""


def tag_for_url(url: str) -> str:
    """"(affiliate link)" when ``url`` is one of the affiliate links here."""
    return AFFILIATE_TAG if any(s.affiliate and s.url == url for s in SERVICES.values()) else ""


def affiliates() -> list[str]:
    return [s.name for s in SERVICES.values() if s.affiliate]


def _names(names: list[str]) -> str:
    return names[0] if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1]


def disclosure() -> str:
    """The one disclosure line, naming every service whose link is an
    affiliate link. '' when none is."""
    names = affiliates()
    if not names:
        return ""
    return (f"{_names(names)} links in this project are affiliate links: the maintainer may earn a "
            "commission, at no extra cost to you.")


DISCLOSURE = disclosure()


def job(name: str) -> dict:
    """One job, with its service's name, link and whether it is an affiliate link."""
    entry = JOBS[name]
    service = SERVICES[entry["service"]]
    return {"job": name, **entry, "name": service.name, "url": service.url,
            "affiliate": service.affiliate, "free": FREE.get(name, "")}


def all_jobs() -> dict:
    """Every job and the disclosure, for the dashboard."""
    return {"jobs": {name: job(name) for name in JOBS}, "disclosure": DISCLOSURE}
