# CAMPER VAN RENTAL CONTRACT
> Sample document for the CamperFlow demo company "Alpine Campers". Not for real use.
Booking number: {{booking.number}}
## 1 | Parties
| LESSOR | RENTER: {{box:!renter.is_company}} individual {{box:renter.is_company}} company |
| Alpine Campers s.r.o., Horská 12, 010 01 Žilina, Slovakia | Full name: {{renter.full_name}} / Date of birth: {{renter.date_of_birth}} / ID document number: {{renter.id_document_number}} |
| Company ID (IČO): 12 345 678 / VAT ID: SK1234567890 | Permanent address / registered office: {{renter.address}} |
| E-mail: info@alpine-campers.example | Company name: {{renter.company_name}} / Company ID (IČO): {{renter.company_ico}} / Tax ID (DIČ): {{renter.company_dic}} / VAT ID: {{renter.company_ic_dph}} / Represented by (name and position): {{renter.represented_by}} |
| (the "Lessor") | Phone: {{renter.phone}} / E-mail: {{renter.email}} / (the "Renter") |

Authorised drivers (Article 1 of the Terms)
| Driver 1 | Driver 2 (optional, free of charge) |
| Full name: {{driver1.name}} | Full name: {{driver2.name}} |
| Driving licence number: {{driver1.licence}} | Driving licence number: {{driver2.licence}} |

Exception to the driver conditions under point 1.7 of the Terms: {{box:ask.driver_exception}} yes, granted for: {{ask.driver_exception_note|—}}
If the Renter is a legal entity, it is responsible for performing this contract even if the vehicle is used by its employees or other authorised persons. The person signing on its behalf declares that they are authorised to do so; the person collecting or returning the vehicle must be authorised for that act (point 1.10 of the Terms).
## 2 | Vehicle
| Make and model: {{vehicle.make_model}} | Year of manufacture: {{vehicle.year}} |
| Registration number: {{vehicle.plate}} | VIN: {{vehicle.vin}} |
| Maximum permitted weight: {{vehicle.max_weight_kg}} kg | Seats / berths: {{vehicle.seats}} / {{vehicle.berths}} |
| GPS tracking system (point 13.3 of the Terms): {{box:vehicle.gps}} yes {{box:!vehicle.gps}} no | Odometer at pickup: {{ask.km_pickup}} |

Fuel at pickup: {{ask.fuel_pickup|full tank}}

Equipment handed over (the detailed condition of the vehicle and equipment, with photographs, is in the handover record annexed to this contract, point 6.5 of the Terms):
{{equipment.table}}
## 3 | Rental period
| Start: {{rental.start_date}} at {{rental.pickup_time}} | End: {{rental.end_date}} at {{rental.return_time}} |
| Pickup place: {{rental.pickup_place}} | Return place: {{rental.return_place}} |
| Number of agreed days (point 6.3 of the Terms): {{rental.days}} |  |

Permitted destination countries (Article 10 of the Terms): {{ask.countries|Slovak Republic only}}
An extension is possible only by agreement under points 6.12 and 14.3 of the Terms. With a VIP package, the agreed earlier or later time is the one stated above (point 6.15 of the Terms).
## 4 | Price, deposit and insurance
| Rental price: {{price.rental}} € | Fees: {{price.fees}} € |
| Extras: {{price.extras}} € | Packages: {{price.packages}} € |
| TOTAL PRICE INCLUDING VAT: {{price.total}} € | Payment: {{box:ask.paid}} paid in full {{box:!ask.paid}} not paid in full |

Items booked:
{{extras.table}}
The VIP package and chosen devices are governed by points 3.13 to 3.16 of the Terms. Starlink data limit (if booked): {{ask.starlink_limit|—}}
Refundable deposit of €1,000 by bank transfer (Article 5 of the Terms): {{box:ask.deposit_received}} received in full {{box:!ask.deposit_received}} not received. The deposit is refunded within three working days of return under point 5.5 of the Terms.
Insurance excess under the vehicle's insurance (point 8.6 of the Terms): {{ask.excess}} € per insured event.
## 5 | Handover, use and return
5.1 The condition of the vehicle, odometer, fuel, cleanliness and equipment at pickup and return are recorded in the handover record with photographs, which forms an integral annex to this contract (Article 6 of the Terms).
5.2 The maximum contractual speed is 110 km/h (point 7.3 of the Terms). 300 km per agreed day are included in the price (point 9.2 of the Terms). The vehicle is handed over and returned with a full tank (point 6.7 of the Terms).
## 6 | Terms and final provisions
6.1 The General Terms and Conditions for the Rental of Camper Vans of Alpine Campers s.r.o. (the "Terms"), version {{terms.version}}, effective from {{terms.effective_date}}, accepted when booking, form part of this contract. The Renter confirms having read them and agrees to their application. The provisions of this contract take precedence over the Terms where consistent with the law.
6.2 This contract is signed on the Lessor's electronic device or on paper in two counterparts under point 12.4 of the Terms. The signed contract is stored as a PDF protected by a SHA-256 fingerprint, and the Renter receives it by e-mail or on the guest page (point 12.5 of the Terms).
6.3 The person signing for the Renter confirms having received information on the processing of personal data under Article 13 of the Terms and the "Privacy Policy". This confirmation is not consent to the processing of personal data.
6.4 By signing, the Renter (or the person acting on its behalf) expressly confirms having read and understood this contract and agreeing to its content and to the stated version of the Terms, and that the signature on this device or document is their own handwritten signature.
6.5 This is a translation; in case of discrepancy, the Slovak version prevails.
| Place of signing: {{sign.place}} | Date of signing: {{sign.date}} |
| For the Lessor: {{staff.name}} | For the Renter: {{renter.signer}} |
| {{signature:staff}} | {{signature:renter}} |
