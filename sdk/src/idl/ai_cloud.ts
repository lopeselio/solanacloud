/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/ai_cloud.json`.
 */
export type AiCloud = {
  "address": "D2RpdkrHaUV7jSko56Te5XSkvkPGxPZMKc3nN8o46XXt",
  "metadata": {
    "name": "aiCloud",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "Private AI cloud: enclave registry and usage escrow"
  },
  "instructions": [
    {
      "name": "approveMeasurement",
      "discriminator": [
        58,
        224,
        184,
        35,
        28,
        100,
        43,
        202
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "measurement",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  101,
                  97,
                  115,
                  117,
                  114,
                  101,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "arg",
                "path": "hash"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "hash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "label",
          "type": "string"
        }
      ]
    },
    {
      "name": "closeSession",
      "discriminator": [
        68,
        114,
        178,
        140,
        222,
        38,
        248,
        211
      ],
      "accounts": [
        {
          "name": "authority",
          "docs": [
            "Either the user (after expiry + grace) or the operator (any time)."
          ],
          "signer": true
        },
        {
          "name": "user",
          "writable": true
        },
        {
          "name": "operator",
          "writable": true
        },
        {
          "name": "provider",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  114,
                  111,
                  118,
                  105,
                  100,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "session.operator",
                "account": "session"
              }
            ]
          }
        },
        {
          "name": "session",
          "docs": [
            "Owned by this program, so a session still delegated to a rollup can't be",
            "closed: it must be committed and undelegated first."
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  101,
                  115,
                  115,
                  105,
                  111,
                  110
                ]
              },
              {
                "kind": "account",
                "path": "session.user",
                "account": "session"
              },
              {
                "kind": "account",
                "path": "session.enclave",
                "account": "session"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "closeSessionPermission",
      "discriminator": [
        97,
        3,
        26,
        72,
        81,
        38,
        231,
        188
      ],
      "accounts": [
        {
          "name": "authority",
          "docs": [
            "The session's user or operator."
          ],
          "signer": true
        },
        {
          "name": "session",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  101,
                  115,
                  115,
                  105,
                  111,
                  110
                ]
              },
              {
                "kind": "account",
                "path": "session.user",
                "account": "session"
              },
              {
                "kind": "account",
                "path": "session.enclave",
                "account": "session"
              }
            ]
          }
        },
        {
          "name": "permission",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  101,
                  114,
                  109,
                  105,
                  115,
                  115,
                  105,
                  111,
                  110,
                  58
                ]
              },
              {
                "kind": "account",
                "path": "session"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                136,
                161,
                10,
                196,
                33,
                152,
                1,
                214,
                246,
                106,
                29,
                60,
                6,
                152,
                192,
                102,
                169,
                175,
                212,
                217,
                180,
                252,
                231,
                71,
                151,
                141,
                209,
                5,
                168,
                212,
                103,
                82
              ]
            }
          }
        },
        {
          "name": "permissionProgram",
          "address": "ACLseoPoyC3cBqoUtkbjZ4aDrkurZW86v19pXz2XQnp1"
        },
        {
          "name": "ephemeralVault",
          "writable": true,
          "address": "MagicVau1t999999999999999999999999999999999"
        },
        {
          "name": "magicProgram",
          "address": "Magic11111111111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "commitSession",
      "discriminator": [
        75,
        2,
        56,
        144,
        89,
        208,
        173,
        167
      ],
      "accounts": [
        {
          "name": "payer",
          "docs": [
            "The session's user or operator."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "session",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  101,
                  115,
                  115,
                  105,
                  111,
                  110
                ]
              },
              {
                "kind": "account",
                "path": "session.user",
                "account": "session"
              },
              {
                "kind": "account",
                "path": "session.enclave",
                "account": "session"
              }
            ]
          }
        },
        {
          "name": "magicProgram",
          "address": "Magic11111111111111111111111111111111111111"
        },
        {
          "name": "magicContext",
          "writable": true,
          "address": "MagicContext1111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "createSessionPermission",
      "discriminator": [
        3,
        187,
        129,
        114,
        173,
        1,
        177,
        179
      ],
      "accounts": [
        {
          "name": "authority",
          "docs": [
            "The session's user or operator."
          ],
          "signer": true
        },
        {
          "name": "session",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  101,
                  115,
                  115,
                  105,
                  111,
                  110
                ]
              },
              {
                "kind": "account",
                "path": "session.user",
                "account": "session"
              },
              {
                "kind": "account",
                "path": "session.enclave",
                "account": "session"
              }
            ]
          }
        },
        {
          "name": "permission",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  101,
                  114,
                  109,
                  105,
                  115,
                  115,
                  105,
                  111,
                  110,
                  58
                ]
              },
              {
                "kind": "account",
                "path": "session"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                136,
                161,
                10,
                196,
                33,
                152,
                1,
                214,
                246,
                106,
                29,
                60,
                6,
                152,
                192,
                102,
                169,
                175,
                212,
                217,
                180,
                252,
                231,
                71,
                151,
                141,
                209,
                5,
                168,
                212,
                103,
                82
              ]
            }
          }
        },
        {
          "name": "permissionProgram",
          "address": "ACLseoPoyC3cBqoUtkbjZ4aDrkurZW86v19pXz2XQnp1"
        },
        {
          "name": "ephemeralVault",
          "writable": true,
          "address": "MagicVau1t999999999999999999999999999999999"
        },
        {
          "name": "magicProgram",
          "address": "Magic11111111111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "delegateSession",
      "discriminator": [
        82,
        83,
        119,
        119,
        196,
        219,
        5,
        197
      ],
      "accounts": [
        {
          "name": "user",
          "writable": true,
          "signer": true
        },
        {
          "name": "enclave"
        },
        {
          "name": "bufferSession",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  117,
                  102,
                  102,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "session"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                178,
                169,
                227,
                177,
                108,
                147,
                188,
                183,
                9,
                165,
                62,
                206,
                58,
                26,
                44,
                108,
                42,
                21,
                181,
                197,
                23,
                8,
                243,
                152,
                11,
                158,
                247,
                255,
                247,
                9,
                227,
                47
              ]
            }
          }
        },
        {
          "name": "delegationRecordSession",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  100,
                  101,
                  108,
                  101,
                  103,
                  97,
                  116,
                  105,
                  111,
                  110
                ]
              },
              {
                "kind": "account",
                "path": "session"
              }
            ],
            "program": {
              "kind": "account",
              "path": "delegationProgram"
            }
          }
        },
        {
          "name": "delegationMetadataSession",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  100,
                  101,
                  108,
                  101,
                  103,
                  97,
                  116,
                  105,
                  111,
                  110,
                  45,
                  109,
                  101,
                  116,
                  97,
                  100,
                  97,
                  116,
                  97
                ]
              },
              {
                "kind": "account",
                "path": "session"
              }
            ],
            "program": {
              "kind": "account",
              "path": "delegationProgram"
            }
          }
        },
        {
          "name": "session",
          "docs": [
            "requires it to be owned by this program, so it must already exist."
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  101,
                  115,
                  115,
                  105,
                  111,
                  110
                ]
              },
              {
                "kind": "account",
                "path": "user"
              },
              {
                "kind": "account",
                "path": "enclave"
              }
            ]
          }
        },
        {
          "name": "validator",
          "optional": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        },
        {
          "name": "ownerProgram",
          "address": "D2RpdkrHaUV7jSko56Te5XSkvkPGxPZMKc3nN8o46XXt"
        },
        {
          "name": "delegationProgram",
          "address": "DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh"
        }
      ],
      "args": []
    },
    {
      "name": "deregisterEnclave",
      "discriminator": [
        153,
        156,
        163,
        215,
        78,
        97,
        35,
        121
      ],
      "accounts": [
        {
          "name": "operator",
          "writable": true,
          "signer": true,
          "relations": [
            "enclave"
          ]
        },
        {
          "name": "enclave",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  110,
                  99,
                  108,
                  97,
                  118,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "operator"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "initialize",
      "discriminator": [
        175,
        175,
        109,
        31,
        13,
        152,
        155,
        237
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "openSession",
      "discriminator": [
        130,
        54,
        124,
        7,
        236,
        20,
        104,
        104
      ],
      "accounts": [
        {
          "name": "user",
          "writable": true,
          "signer": true
        },
        {
          "name": "enclave"
        },
        {
          "name": "measurement",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  101,
                  97,
                  115,
                  117,
                  114,
                  101,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "enclave.measurement",
                "account": "enclave"
              }
            ]
          }
        },
        {
          "name": "provider",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  114,
                  111,
                  118,
                  105,
                  100,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "enclave.operator",
                "account": "enclave"
              }
            ]
          }
        },
        {
          "name": "session",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  101,
                  115,
                  115,
                  105,
                  111,
                  110
                ]
              },
              {
                "kind": "account",
                "path": "user"
              },
              {
                "kind": "account",
                "path": "enclave"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        },
        {
          "name": "durationSecs",
          "type": "i64"
        }
      ]
    },
    {
      "name": "processUndelegation",
      "discriminator": [
        196,
        28,
        41,
        206,
        48,
        37,
        51,
        167
      ],
      "accounts": [
        {
          "name": "baseAccount",
          "writable": true
        },
        {
          "name": "buffer",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  117,
                  110,
                  100,
                  101,
                  108,
                  101,
                  103,
                  97,
                  116,
                  101,
                  45,
                  98,
                  117,
                  102,
                  102,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "baseAccount"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                181,
                183,
                0,
                225,
                242,
                87,
                58,
                192,
                204,
                6,
                34,
                1,
                52,
                74,
                207,
                151,
                184,
                53,
                6,
                235,
                140,
                229,
                25,
                152,
                204,
                98,
                126,
                24,
                147,
                128,
                167,
                62
              ]
            }
          }
        },
        {
          "name": "payer",
          "writable": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "accountSeeds",
          "type": {
            "vec": "bytes"
          }
        }
      ]
    },
    {
      "name": "recordUsage",
      "discriminator": [
        185,
        5,
        42,
        72,
        185,
        187,
        202,
        147
      ],
      "accounts": [
        {
          "name": "operator",
          "docs": [
            "Not writable: inside an ephemeral rollup every writable account must be",
            "delegated, and the operator's wallet is not."
          ],
          "signer": true,
          "relations": [
            "session"
          ]
        },
        {
          "name": "session",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  101,
                  115,
                  115,
                  105,
                  111,
                  110
                ]
              },
              {
                "kind": "account",
                "path": "session.user",
                "account": "session"
              },
              {
                "kind": "account",
                "path": "session.enclave",
                "account": "session"
              }
            ]
          }
        },
        {
          "name": "instructions",
          "address": "Sysvar1nstructions1111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "registerEnclave",
      "discriminator": [
        212,
        174,
        251,
        235,
        52,
        145,
        141,
        168
      ],
      "accounts": [
        {
          "name": "operator",
          "writable": true,
          "signer": true,
          "relations": [
            "provider"
          ]
        },
        {
          "name": "measurement",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  101,
                  97,
                  115,
                  117,
                  114,
                  101,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "measurement.hash",
                "account": "measurement"
              }
            ]
          }
        },
        {
          "name": "provider",
          "docs": [
            "Enclaves are listed under a provider, which carries the reputation."
          ],
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  114,
                  111,
                  118,
                  105,
                  100,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "operator"
              }
            ]
          }
        },
        {
          "name": "enclave",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  110,
                  99,
                  108,
                  97,
                  118,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "operator"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "args",
          "type": {
            "defined": {
              "name": "registerEnclaveArgs"
            }
          }
        }
      ]
    },
    {
      "name": "registerProvider",
      "discriminator": [
        254,
        209,
        54,
        184,
        46,
        197,
        109,
        78
      ],
      "accounts": [
        {
          "name": "operator",
          "writable": true,
          "signer": true
        },
        {
          "name": "provider",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  114,
                  111,
                  118,
                  105,
                  100,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "operator"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "name",
          "type": "string"
        },
        {
          "name": "url",
          "type": "string"
        }
      ]
    },
    {
      "name": "setMeasurementApproval",
      "discriminator": [
        105,
        5,
        81,
        121,
        233,
        250,
        152,
        121
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "measurement",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  101,
                  97,
                  115,
                  117,
                  114,
                  101,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "measurement.hash",
                "account": "measurement"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "approved",
          "type": "bool"
        }
      ]
    },
    {
      "name": "settleUsage",
      "discriminator": [
        61,
        174,
        167,
        9,
        21,
        219,
        242,
        117
      ],
      "accounts": [
        {
          "name": "operator",
          "writable": true,
          "signer": true,
          "relations": [
            "session"
          ]
        },
        {
          "name": "session",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  101,
                  115,
                  115,
                  105,
                  111,
                  110
                ]
              },
              {
                "kind": "account",
                "path": "session.user",
                "account": "session"
              },
              {
                "kind": "account",
                "path": "session.enclave",
                "account": "session"
              }
            ]
          }
        },
        {
          "name": "provider",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  114,
                  111,
                  118,
                  105,
                  100,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "operator"
              }
            ]
          }
        },
        {
          "name": "instructions",
          "address": "Sysvar1nstructions1111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "topUpSession",
      "discriminator": [
        38,
        46,
        22,
        233,
        201,
        167,
        226,
        28
      ],
      "accounts": [
        {
          "name": "user",
          "writable": true,
          "signer": true,
          "relations": [
            "session"
          ]
        },
        {
          "name": "session",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  101,
                  115,
                  115,
                  105,
                  111,
                  110
                ]
              },
              {
                "kind": "account",
                "path": "user"
              },
              {
                "kind": "account",
                "path": "session.enclave",
                "account": "session"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        },
        {
          "name": "extendSecs",
          "type": "i64"
        }
      ]
    },
    {
      "name": "undelegateSession",
      "discriminator": [
        110,
        234,
        80,
        245,
        77,
        79,
        58,
        116
      ],
      "accounts": [
        {
          "name": "payer",
          "docs": [
            "The session's user or operator."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "session",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  101,
                  115,
                  115,
                  105,
                  111,
                  110
                ]
              },
              {
                "kind": "account",
                "path": "session.user",
                "account": "session"
              },
              {
                "kind": "account",
                "path": "session.enclave",
                "account": "session"
              }
            ]
          }
        },
        {
          "name": "magicProgram",
          "address": "Magic11111111111111111111111111111111111111"
        },
        {
          "name": "magicContext",
          "writable": true,
          "address": "MagicContext1111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "updateEnclave",
      "discriminator": [
        60,
        46,
        37,
        203,
        79,
        1,
        189,
        172
      ],
      "accounts": [
        {
          "name": "operator",
          "signer": true,
          "relations": [
            "enclave"
          ]
        },
        {
          "name": "enclave",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  110,
                  99,
                  108,
                  97,
                  118,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "operator"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "args",
          "type": {
            "defined": {
              "name": "updateEnclaveArgs"
            }
          }
        }
      ]
    },
    {
      "name": "updateProvider",
      "discriminator": [
        52,
        208,
        141,
        191,
        164,
        54,
        108,
        150
      ],
      "accounts": [
        {
          "name": "operator",
          "signer": true,
          "relations": [
            "provider"
          ]
        },
        {
          "name": "provider",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  114,
                  111,
                  118,
                  105,
                  100,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "operator"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "name",
          "type": {
            "option": "string"
          }
        },
        {
          "name": "url",
          "type": {
            "option": "string"
          }
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "config",
      "discriminator": [
        155,
        12,
        170,
        224,
        30,
        250,
        204,
        130
      ]
    },
    {
      "name": "enclave",
      "discriminator": [
        222,
        166,
        223,
        252,
        18,
        3,
        84,
        34
      ]
    },
    {
      "name": "measurement",
      "discriminator": [
        102,
        58,
        48,
        155,
        68,
        220,
        172,
        169
      ]
    },
    {
      "name": "provider",
      "discriminator": [
        164,
        180,
        71,
        17,
        75,
        216,
        80,
        195
      ]
    },
    {
      "name": "session",
      "discriminator": [
        243,
        81,
        72,
        115,
        214,
        188,
        72,
        144
      ]
    }
  ],
  "events": [
    {
      "name": "enclaveRegistered",
      "discriminator": [
        139,
        187,
        11,
        241,
        61,
        63,
        139,
        142
      ]
    },
    {
      "name": "measurementUpdated",
      "discriminator": [
        56,
        231,
        74,
        140,
        239,
        74,
        9,
        85
      ]
    },
    {
      "name": "providerRegistered",
      "discriminator": [
        38,
        209,
        137,
        78,
        185,
        19,
        147,
        14
      ]
    },
    {
      "name": "sessionClosed",
      "discriminator": [
        57,
        237,
        11,
        243,
        194,
        34,
        120,
        27
      ]
    },
    {
      "name": "sessionDelegated",
      "discriminator": [
        196,
        91,
        183,
        117,
        146,
        74,
        195,
        49
      ]
    },
    {
      "name": "sessionFunded",
      "discriminator": [
        128,
        20,
        125,
        130,
        65,
        12,
        4,
        71
      ]
    },
    {
      "name": "usageRecorded",
      "discriminator": [
        166,
        48,
        40,
        58,
        58,
        110,
        192,
        89
      ]
    },
    {
      "name": "usageSettled",
      "discriminator": [
        34,
        78,
        6,
        42,
        206,
        77,
        112,
        167
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "unauthorized",
      "msg": "Signer is not authorized for this action"
    },
    {
      "code": 6001,
      "name": "measurementNotApproved",
      "msg": "Enclave measurement is not approved"
    },
    {
      "code": 6002,
      "name": "enclaveInactive",
      "msg": "Enclave is not active"
    },
    {
      "code": 6003,
      "name": "stringTooLong",
      "msg": "String exceeds maximum length"
    },
    {
      "code": 6004,
      "name": "invalidAmount",
      "msg": "Amount must be greater than zero"
    },
    {
      "code": 6005,
      "name": "invalidDuration",
      "msg": "Session duration must be positive"
    },
    {
      "code": 6006,
      "name": "spendNotMonotonic",
      "msg": "Cumulative spend must not decrease"
    },
    {
      "code": 6007,
      "name": "exceedsDeposit",
      "msg": "Cumulative spend exceeds session deposit"
    },
    {
      "code": 6008,
      "name": "sessionNotExpired",
      "msg": "Session has not expired yet"
    },
    {
      "code": 6009,
      "name": "sessionExpired",
      "msg": "Session has expired"
    },
    {
      "code": 6010,
      "name": "missingReceipt",
      "msg": "Settlement must be preceded by an Ed25519 receipt verification"
    },
    {
      "code": 6011,
      "name": "invalidReceipt",
      "msg": "Malformed receipt or Ed25519 instruction"
    },
    {
      "code": 6012,
      "name": "receiptSignerMismatch",
      "msg": "Receipt was not signed by the session's enclave key"
    },
    {
      "code": 6013,
      "name": "receiptSessionMismatch",
      "msg": "Receipt is for a different session"
    },
    {
      "code": 6014,
      "name": "overflow",
      "msg": "Arithmetic overflow"
    },
    {
      "code": 6015,
      "name": "sessionNotOwned",
      "msg": "Session is not owned by this program (already delegated?)"
    }
  ],
  "types": [
    {
      "name": "config",
      "docs": [
        "Global program configuration."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "enclave",
      "docs": [
        "A running enclave operated by `operator`."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "operator",
            "type": "pubkey"
          },
          {
            "name": "signer",
            "docs": [
              "ed25519 key generated inside the TEE; signs usage receipts and is bound",
              "to the attestation report's user data."
            ],
            "type": "pubkey"
          },
          {
            "name": "measurement",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "model",
            "type": "string"
          },
          {
            "name": "endpoint",
            "type": "string"
          },
          {
            "name": "pricePerThousandTokens",
            "docs": [
              "Lamports charged per 1,000 tokens (prompt + completion)."
            ],
            "type": "u64"
          },
          {
            "name": "active",
            "type": "bool"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "enclaveRegistered",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "enclave",
            "type": "pubkey"
          },
          {
            "name": "operator",
            "type": "pubkey"
          },
          {
            "name": "signer",
            "type": "pubkey"
          },
          {
            "name": "measurement",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          }
        ]
      }
    },
    {
      "name": "measurement",
      "docs": [
        "An approved enclave image. `hash` is the SHA-256 of the TEE measurement",
        "(e.g. TDX MRTD/RTMRs + GPU firmware) produced by a reproducible build."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "hash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "approved",
            "type": "bool"
          },
          {
            "name": "label",
            "type": "string"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "measurementUpdated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "hash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "approved",
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "provider",
      "docs": [
        "A marketplace provider: one per operator, kept across enclave",
        "re-registrations so reputation survives image upgrades. Only the program",
        "writes the counters, from sessions it escrows and receipts it verifies."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "operator",
            "type": "pubkey"
          },
          {
            "name": "name",
            "type": "string"
          },
          {
            "name": "url",
            "type": "string"
          },
          {
            "name": "registeredAt",
            "type": "i64"
          },
          {
            "name": "sessionsOpened",
            "docs": [
              "Sessions users have funded against this provider's enclaves."
            ],
            "type": "u64"
          },
          {
            "name": "settlements",
            "docs": [
              "Settlements that paid out against a verified enclave receipt."
            ],
            "type": "u64"
          },
          {
            "name": "lamportsEarned",
            "docs": [
              "Total lamports earned through verified receipts."
            ],
            "type": "u64"
          },
          {
            "name": "lastSettledAt",
            "type": "i64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "providerRegistered",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "provider",
            "type": "pubkey"
          },
          {
            "name": "operator",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "registerEnclaveArgs",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "signer",
            "type": "pubkey"
          },
          {
            "name": "model",
            "type": "string"
          },
          {
            "name": "endpoint",
            "type": "string"
          },
          {
            "name": "pricePerThousandTokens",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "session",
      "docs": [
        "Escrowed usage session between a user and an enclave.",
        "Lamports held = rent + (deposited - spent)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "user",
            "type": "pubkey"
          },
          {
            "name": "enclave",
            "type": "pubkey"
          },
          {
            "name": "operator",
            "docs": [
              "Copied from the enclave at open time so the session can be settled or",
              "closed even if the enclave is later deregistered."
            ],
            "type": "pubkey"
          },
          {
            "name": "signer",
            "docs": [
              "Enclave receipt-signing key at open time. `settle_usage` only pays out",
              "against receipts signed by this key."
            ],
            "type": "pubkey"
          },
          {
            "name": "deposited",
            "type": "u64"
          },
          {
            "name": "spent",
            "docs": [
              "Cumulative cost proven by enclave-signed receipts."
            ],
            "type": "u64"
          },
          {
            "name": "paid",
            "docs": [
              "Lamports already transferred to the operator. `paid <= spent <= deposited`.",
              "Inside a private rollup `spent` grows while `paid` stays put; the",
              "difference is paid out on the base layer when the session is closed."
            ],
            "type": "u64"
          },
          {
            "name": "expiresAt",
            "type": "i64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "sessionClosed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "session",
            "type": "pubkey"
          },
          {
            "name": "refunded",
            "type": "u64"
          },
          {
            "name": "paidAtClose",
            "docs": [
              "Recorded spend paid to the operator by the close itself (net settlement)."
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "sessionDelegated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "session",
            "type": "pubkey"
          },
          {
            "name": "validator",
            "type": {
              "option": "pubkey"
            }
          }
        ]
      }
    },
    {
      "name": "sessionFunded",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "session",
            "type": "pubkey"
          },
          {
            "name": "deposited",
            "type": "u64"
          },
          {
            "name": "expiresAt",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "updateEnclaveArgs",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "endpoint",
            "type": {
              "option": "string"
            }
          },
          {
            "name": "pricePerThousandTokens",
            "type": {
              "option": "u64"
            }
          },
          {
            "name": "active",
            "type": {
              "option": "bool"
            }
          }
        ]
      }
    },
    {
      "name": "usageRecorded",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "session",
            "type": "pubkey"
          },
          {
            "name": "cumulativeSpent",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "usageSettled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "session",
            "type": "pubkey"
          },
          {
            "name": "cumulativeSpent",
            "type": "u64"
          },
          {
            "name": "delta",
            "type": "u64"
          }
        ]
      }
    }
  ]
};
